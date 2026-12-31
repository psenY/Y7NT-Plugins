import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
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
  workDir = mkdtempSync(join(tmpdir(), "y7nt-style-studio-test-"));
  const buildDir = join(workDir, "bundles");
  mainMod = await bundleForTest(join(SRC_DIR, "main.ts"), join(buildDir, "main.mjs"), "node", "esm");
  rendererMod = await bundleForTest(join(SRC_DIR, "renderer.ts"), join(buildDir, "renderer.mjs"), "browser", "esm");
});

after(() => {
  if (workDir && existsSync(workDir)) {
    rmSync(workDir, { recursive: true, force: true });
  }
});

function createMockContext(dataDir, initialConfig = {}) {
  let config = { ...mainMod.DEFAULT_STYLE_CONFIG, ...initialConfig };
  const configListeners = new Set();
  const windowCreatedListeners = new Set();
  const windowDestroyedListeners = new Set();
  const settingsPages = [];
  const effects = [];
  const logs = [];
  const windows = [];

  const createWin = (id) => {
    const sent = [];
    let destroyed = false;
    return {
      id,
      webContentsId: id * 10,
      role: "main",
      url: "app://qqnt",
      title: `Window ${id}`,
      createdAt: Date.now(),
      sent,
      isDestroyed: () => destroyed,
      isVisible: () => !destroyed,
      send: (channel, ...args) => {
        sent.push({ channel, args });
      },
      destroy: () => {
        destroyed = true;
        for (const fn of windowDestroyedListeners) fn(id);
      },
    };
  };

  const mainWin = createWin(1);
  windows.push(mainWin);

  const ipcHandles = new Map();
  const ipcMain = {
    handle: (ch, handler) => ipcHandles.set(ch, handler),
    removeHandler: (ch) => ipcHandles.delete(ch),
  };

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
      debug: (msg, meta) => logs.push({ level: "debug", msg, meta }),
      info: (msg, meta) => logs.push({ level: "info", msg, meta }),
      warn: (msg, meta) => logs.push({ level: "warn", msg, meta }),
      error: (msg, meta) => logs.push({ level: "error", msg, meta }),
      child: () => ctx.logger,
      recent: () => [],
    },
    config: {
      get: () => ({ ...config }),
      set: async (next) => {
        const prev = { ...config };
        config = { ...next };
        for (const fn of configListeners) fn({ ...config }, prev);
      },
      patch: async (partial) => {
        const prev = { ...config };
        config = { ...config, ...partial };
        for (const fn of configListeners) fn({ ...config }, prev);
        return { ...config };
      },
      onChange: (fn) => {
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
    electron: {
      preloads: {
        register: () => () => {},
        list: () => [],
        unregister: () => false,
        sync: () => {},
      },
      ipc: {
        observe: () => () => {},
        transform: () => () => {},
        emit: async () => ({ action: "pass" }),
      },
      registerScheme: () => () => {},
      listSchemes: () => [],
      listWindows: () => windows,
      getWindowsByRole: (role) => windows.filter((w) => w.role === role),
      onWindowCreated: (fn) => {
        windowCreatedListeners.add(fn);
        return () => windowCreatedListeners.delete(fn);
      },
      onWindowDestroyed: (fn) => {
        windowDestroyedListeners.add(fn);
        return () => windowDestroyedListeners.delete(fn);
      },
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
      throw new Error("not used");
    },
    effect: (fn) => {
      effects.push(fn);
      return fn;
    },
    getMetrics: () => ({
      pluginId: "y7nt-style-studio",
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

  return {
    ctx,
    ipcMain,
    ipcHandles,
    mainWin,
    windows,
    settingsPages,
    effects,
    logs,
    spawnWindow: (id) => {
      const win = createWin(id);
      windows.push(win);
      for (const fn of windowCreatedListeners) fn(win);
      return win;
    },
    configListenerCount: () => configListeners.size,
    windowListenerCount: () => windowCreatedListeners.size,
  };
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this._textContent = "";
    this.listeners = new Map();
    this.className = "";
    this.type = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.placeholder = "";
    this.min = "";
    this.max = "";
    this.step = "";
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join("");
  }

  set textContent(val) {
    this._textContent = String(val);
    this.children = [];
  }

  set innerHTML(_val) {
    throw new Error("innerHTML is forbidden in Style Studio UI");
  }

  setAttribute(name, val) {
    this.attributes.set(name, String(val));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child) {
    if (child.parentNode) child.remove();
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
    for (const fn of set) fn(event);
  }

  querySelectorAll(selector) {
    const out = [];
    const matchExact = /^style\[([a-z0-9-]+)="([^"]+)"\]$/i.exec(selector);
    const matchAttr = /^style\[([a-z0-9-]+)\]$/i.exec(selector);
    const visit = (node) => {
      for (const child of node.children) {
        if (child.tagName === "STYLE") {
          if (matchExact && child.getAttribute(matchExact[1]) === matchExact[2]) {
            out.push(child);
          } else if (matchAttr && child.getAttribute(matchAttr[1]) !== null) {
            out.push(child);
          }
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  findAllByClass(cls) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.className.split(/\s+/).includes(cls)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  findAllByTag(tag) {
    const upper = tag.toUpperCase();
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.tagName === upper) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function createFakeDom() {
  const windowListeners = new Map();
  const win = {
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event) => {
      const set = windowListeners.get(event.type);
      if (!set) return;
      for (const fn of set) fn(event);
    },
    listenerCount: (type) => windowListeners.get(type)?.size ?? 0,
  };

  const doc = {
    defaultView: win,
    createElement: (tag) => new FakeElement(tag, doc),
  };
  doc.documentElement = new FakeElement("html", doc);
  doc.head = new FakeElement("head", doc);
  doc.body = new FakeElement("body", doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);

  return { doc, win };
}

describe("manifest & Tier 0 SAFE compliance", () => {
  it("declares strict Tier 0 SAFE manifest vNext metadata and configSchema", () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8"));
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt-style-studio");
    assert.equal(manifest.version, "1.1.0");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.securityProfile, "safe");
    assert.equal(manifest.category, "theme");
    assert.deepEqual(manifest.permissions, ["fs:plugin-data", "window:observe"]);
    assert.deepEqual(manifest.replaces, [
      "transitio",
      "background_plugin",
      "telegram_theme",
      "mspring_theme",
    ]);
    assert.deepEqual(manifest.entry, {
      main: "./dist/main.cjs",
      renderer: "./dist/renderer.mjs",
    });
    assert.equal(existsSync(join(SRC_DIR, "preload.ts")), false);
    assert.deepEqual(manifest.ipcChannels, {
      invoke: [
        "y7nt-style-studio:getState",
        "y7nt-style-studio:saveSnippet",
        "y7nt-style-studio:deleteSnippet",
        "y7nt-style-studio:setSnippetEnabled",
        "y7nt-style-studio:reorderSnippets",
        "y7nt-style-studio:updateConfig",
        "y7nt-style-studio:resetStyles",
      ],
      events: ["y7nt-style-studio:stylesUpdated"],
    });

    const schema = manifest.configSchema;
    assert.equal(schema.fontSizePx.minimum, 10);
    assert.equal(schema.fontSizePx.maximum, 28);
    assert.equal(schema.fontSizePx.default, 14);
    assert.equal(schema.bubbleRadiusPx.minimum, 0);
    assert.equal(schema.bubbleRadiusPx.maximum, 28);
    assert.equal(schema.bubbleRadiusPx.default, 10);
    assert.equal(schema.accentColor.default, "");
    assert.equal(schema.wallpaperPath.default, "");
    assert.equal(schema.wallpaperOpacity.minimum, 0);
    assert.equal(schema.wallpaperOpacity.maximum, 1);
    assert.equal(schema.wallpaperOpacity.default, 0.15);
    assert.equal(schema.enabledSnippets.default, "");
  });

  it("contains zero forbidden APIs, zero require.cache electron access, zero any, zero innerHTML", () => {
    for (const file of readdirSync(SRC_DIR)) {
      if (!file.endsWith(".ts")) continue;
      const src = readFileSync(join(SRC_DIR, file), "utf8");
      assert.equal(/\bsendSync\b/.test(src), false, `${file} uses sendSync`);
      assert.equal(/\bsetInterval\s*\(/.test(src), false, `${file} uses setInterval`);
      assert.equal(/\bXMLHttpRequest\b/.test(src), false, `${file} uses XMLHttpRequest`);
      assert.equal(/require\.cache\s*\[\s*["']electron["']\s*\]/.test(src), false, `${file} mutates require.cache`);
      assert.equal(/@ts-ignore|@ts-expect-error/.test(src), false, `${file} uses ts-ignore`);
      assert.equal(/:\s*any\b|\bas\s+any\b/.test(src), false, `${file} uses any`);
      assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/.test(src), false, `${file} uses unsafe HTML sink`);
    }
  });
});

describe("css-builder sanitization & injection defense", () => {
  it("sanitizes accentColor and blocks CSS/JS injections", () => {
    assert.equal(mainMod.sanitizeCssColor("#0099ff"), "#0099ff");
    assert.equal(mainMod.sanitizeCssColor("#0f8a"), "#0f8a");
    assert.equal(mainMod.sanitizeCssColor("rgb(12, 34, 56)"), "rgb(12, 34, 56)");
    assert.equal(mainMod.sanitizeCssColor("rgba(12, 34, 56, 0.5)"), "rgba(12, 34, 56, 0.5)");
    assert.equal(mainMod.sanitizeCssColor("oklch(0.7 0.15 240 / 80%)"), "oklch(0.7 0.15 240 / 80%)");
    assert.equal(mainMod.sanitizeCssColor("rebeccapurple"), "rebeccapurple");

    const payloads = [
      "red; background: url(http://evil.com/x)",
      "#fff} body{display:none}",
      "expression(alert(1))",
      "javascript:alert(1)",
      "url(http://evil.example/tracker.png)",
      "red /* comment */",
      "red\ncolor: blue",
      "var(--other)",
    ];
    for (const bad of payloads) {
      assert.equal(mainMod.sanitizeCssColor(bad), "", `should block color: ${bad}`);
    }
  });

  it("sanitizes fontFamily and blocks CSS injections", () => {
    assert.equal(
      mainMod.sanitizeFontFamily('Microsoft YaHei, "Noto Sans CJK SC", sans-serif'),
      '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
    );
    const badFonts = [
      "Arial; } body { background: red",
      "url(http://evil.com/f.woff2)",
      "expression(alert(1))",
      "javascript:alert(1)",
      "Arial</style><script>alert(1)</script>",
      "@import url(https://evil.com)",
      "Arial\\27",
    ];
    for (const bad of badFonts) {
      assert.equal(mainMod.sanitizeFontFamily(bad), "", `should block font: ${bad}`);
    }
  });

  it("sanitizes wallpaperPath strictly to local:/// raster images", () => {
    assert.equal(
      mainMod.sanitizeLocalWallpaperPath("C:\\Users\\demo\\My Wall.png"),
      "local:///C:/Users/demo/My%20Wall.png",
    );
    assert.equal(
      mainMod.sanitizeLocalWallpaperPath("/home/user/bg.webp"),
      "local:///home/user/bg.webp",
    );
    assert.equal(
      mainMod.sanitizeLocalWallpaperPath("local:///D:/pics/sky.jpg"),
      "local:///D:/pics/sky.jpg",
    );

    const badPaths = [
      "https://evil.com/wall.png",
      "http://evil.com/wall.png",
      "ftp://evil.com/wall.png",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd.png",
      "local://evil.com/wall.png",
      "\\\\server\\share\\wall.png",
      "//server/share/wall.png",
      "/home/user/../../etc/secret.png",
      "/home/user/%2e%2e/secret.png",
      "/home/user/wall.svg",
      "C:\\a.png); background: url(http://evil.com",
      "/tmp/a.png; } body { color: red }",
      "relative/wall.png",
      "/tmp/wall.png?token=abc",
    ];
    for (const bad of badPaths) {
      assert.equal(mainMod.sanitizeLocalWallpaperPath(bad), "", `should block wallpaper: ${bad}`);
    }
  });

  it("sanitizes snippet CSS against </style>, expression(), javascript:, and remote URLs", () => {
    const raw = [
      ".msg { color: var(--text_primary); }",
      '@import url("https://evil.example/a.css");',
      ".x { background: url(http://evil.example/t.png); width: expression(alert(1)); }",
      ".y { behavior: javascript:alert(1); }",
      "</style><script>alert(1)</script>",
      "/* null */\0.ok { padding: 4px; }",
    ].join("\n");

    const safe = mainMod.sanitizeSnippetCss(raw);
    assert.match(safe, /\.msg \{ color: var\(--text_primary\); \}/);
    assert.match(safe, /\.ok \{ padding: 4px; \}/);
    assert.equal(/<\/style/i.test(safe), false);
    assert.equal(/https?:\/\/evil\.example/i.test(safe), false);
    assert.equal(/expression\s*\(/i.test(safe), false);
    assert.equal(/javascript\s*:/i.test(safe), false);
    assert.equal(safe.includes("\0"), false);
  });

  it("builds clamped style payloads in enabled snippet order", () => {
    const payloads = mainMod.buildStylePayloads(
      {
        fontFamily: "Inter, sans-serif",
        fontSizePx: 99,
        bubbleRadiusPx: -5,
        accentColor: "#123456",
        wallpaperPath: "/home/demo/wall.png",
        wallpaperOpacity: 2.5,
        enabledSnippets: "b.css,a.css",
      },
      [
        { name: "b.css", css: ".b { opacity: 1; }", sizeBytes: 18, updatedAt: 1, enabled: true, order: 0 },
        { name: "a.css", css: ".a { opacity: 0.9; }", sizeBytes: 20, updatedAt: 1, enabled: true, order: 1 },
        { name: "off.css", css: ".off {}", sizeBytes: 7, updatedAt: 1, enabled: false, order: 2 },
      ],
    );

    assert.deepEqual(
      payloads.map((p) => p.id),
      [
        "y7nt-style-studio:vars",
        "y7nt-style-studio:wallpaper",
        "y7nt-style-studio:snippet:b.css",
        "y7nt-style-studio:snippet:a.css",
      ],
    );
    assert.match(payloads[0].css, /--y7nt-font-size: 28px;/);
    assert.match(payloads[0].css, /--y7nt-bubble-radius: 0px;/);
    assert.match(payloads[1].css, /opacity: 1;/);
    assert.match(payloads[1].css, /local:\/\/\/home\/demo\/wall\.png/);
  });
});

describe("SnippetStore guards, atomic writes & debounced fs.watch", () => {
  it("blocks traversal, invalid extensions, hidden files, reserved names, and oversized snippets", () => {
    const dir = mkdtempSync(join(workDir, "store-guards-"));
    const store = new mainMod.SnippetStore({ dataDir: dir });

    const invalidNames = [
      "",
      "../evil.css",
      "..\\evil.css",
      "/etc/passwd.css",
      "C:\\evil.css",
      "sub/dir.css",
      ".hidden.css",
      "foo..bar.css",
      "bad.js",
      "bad.css.txt",
      "noext",
      "CON.css",
      "foo:bar.css",
      "foo\0.css",
      "trailing.css ",
    ];

    for (const bad of invalidNames) {
      assert.throws(() => store.writeSnippet(bad, ".a{}"), `should reject ${JSON.stringify(bad)}`);
    }

    const tooBig = "a".repeat(512 * 1024 + 1);
    assert.throws(() => store.writeSnippet("huge.css", tooBig), /exceeding/i);

    // Plant an oversized file directly on disk and ensure list() skips it with warning.
    store.ensureDir();
    writeFileSync(join(store.snippetsDir, "planted-big.css"), tooBig, "utf8");
    const snap = store.list();
    assert.equal(snap.snippets.length, 0);
    assert.ok(snap.warnings.some((w) => w.name === "planted-big.css" && w.reason === "size-limit-exceeded"));

    store.dispose();
  });

  it("rejects symlink escapes when symlink creation is permitted", (t) => {
    const dir = mkdtempSync(join(workDir, "store-symlink-"));
    const outsideFile = join(dir, "secret.css");
    writeFileSync(outsideFile, ".secret { color: red; }", "utf8");

    const store = new mainMod.SnippetStore({ dataDir: join(dir, "plugin-data") });
    store.ensureDir();
    const linkPath = join(store.snippetsDir, "escape.css");

    try {
      symlinkSync(outsideFile, linkPath);
    } catch {
      store.dispose();
      t.skip("OS does not permit unprivileged symlink creation");
      return;
    }

    assert.throws(() => store.readSnippet("escape.css"), /symlink/i);
    assert.throws(() => store.writeSnippet("escape.css", ".x{}"), /symlink/i);
    assert.throws(() => store.deleteSnippet("escape.css"), /symlink/i);

    const snap = store.list("escape.css");
    assert.equal(snap.snippets.length, 0);
    assert.ok(snap.warnings.some((w) => w.name === "escape.css" && w.reason === "symlink-forbidden"));

    store.dispose();
  });

  it("performs atomic write/overwrite/delete without leaving .tmp files", () => {
    const dir = mkdtempSync(join(workDir, "store-atomic-"));
    const store = new mainMod.SnippetStore({ dataDir: dir });

    store.writeSnippet("theme.css", ".a { color: #111; }");
    assert.equal(store.readSnippet("theme.css"), ".a { color: #111; }");
    store.writeSnippet("theme.css", ".a { color: #222; }");
    assert.equal(store.readSnippet("theme.css"), ".a { color: #222; }");

    const files = readdirSync(store.snippetsDir);
    assert.deepEqual(files, ["theme.css"]);

    assert.equal(store.deleteSnippet("theme.css"), true);
    assert.equal(store.deleteSnippet("theme.css"), false);
    assert.deepEqual(readdirSync(store.snippetsDir), []);
    store.dispose();
  });

  it("hot reloads via debounced fs.watch and stops cleanly on dispose()", async () => {
    const dir = mkdtempSync(join(workDir, "store-watch-"));
    const store = new mainMod.SnippetStore({ dataDir: dir, debounceMs: 40 });
    const events = [];
    store.onChange((snap) => events.push(snap.snippets.map((s) => `${s.name}:${s.css}`)));
    store.startWatching(() => "hot.css");

    // Rapid writes should collapse into a single debounced callback.
    writeFileSync(join(store.snippetsDir, "hot.css"), ".v1{}", "utf8");
    writeFileSync(join(store.snippetsDir, "hot.css"), ".v2{}", "utf8");
    writeFileSync(join(store.snippetsDir, "hot.css"), ".v3{}", "utf8");

    await new Promise((r) => setTimeout(r, 250));
    assert.ok(events.length >= 1, "expected debounced reload event");
    const last = events[events.length - 1];
    assert.deepEqual(last, ["hot.css:.v3{}"]);

    const countBeforeDispose = events.length;
    store.dispose();
    writeFileSync(join(store.snippetsDir, "hot.css"), ".v4{}", "utf8");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(events.length, countBeforeDispose, "no reload events after dispose");
  });
});

describe("main lifecycle, IPC handlers, preload bridge & renderer UI", () => {
  it("runs full activate()/deactivate() lifecycle with IPC, new windows, and emergency reset", async () => {
    const dataDir = mkdtempSync(join(workDir, "lifecycle-"));
    const env = createMockContext(dataDir, { accentColor: "#0099ff" });

    await mainMod.activate(env.ctx, { ipcMain: env.ipcMain, watchDebounceMs: 30 });
    assert.equal(env.settingsPages.length, 1);
    assert.equal(env.ipcHandles.size, 7);
    assert.ok(env.mainWin.sent.length >= 1);

    const saveHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.saveSnippet);
    const enableHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.setSnippetEnabled);
    const reorderHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.reorderSnippets);
    const updateHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.updateConfig);
    const deleteHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.deleteSnippet);
    const resetHandler = env.ipcHandles.get(mainMod.STYLE_STUDIO_IPC_CHANNELS.resetStyles);

    await saveHandler(null, "first.css", ".first { color: #111; }");
    await saveHandler(null, "second.css", ".second { color: #222; }");
    await enableHandler(null, "first.css", true);
    await enableHandler(null, "second.css", true);

    const reordered = await reorderHandler(null, ["second.css", "first.css"]);
    assert.equal(reordered.ok, true);
    assert.equal(reordered.state.config.enabledSnippets, "second.css,first.css");
    assert.deepEqual(
      reordered.state.styles.filter((s) => s.source === "snippet").map((s) => s.name),
      ["second.css", "first.css"],
    );

    const badColor = await updateHandler(null, { accentColor: "red; background: url(http://evil)" });
    assert.equal(badColor.ok, false);

    // Newly created window immediately receives active styles.
    const secondWin = env.spawnWindow(2);
    assert.equal(secondWin.sent.length, 1);
    assert.equal(secondWin.sent[0].channel, mainMod.STYLE_STUDIO_IPC_CHANNELS.stylesUpdated);

    // Delete removes snippet from disk & enabledSnippets.
    const delRes = await deleteHandler(null, "first.css");
    assert.equal(delRes.ok, true);
    assert.equal(delRes.state.config.enabledSnippets, "second.css");

    // Emergency reset clears styles across ALL windows immediately.
    const resetRes = await resetHandler(null);
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.state.reset, true);
    assert.deepEqual(resetRes.state.styles, []);
    assert.equal(resetRes.state.config.enabledSnippets, "");
    assert.equal(resetRes.state.config.accentColor, "");

    const lastMainMsg = env.mainWin.sent[env.mainWin.sent.length - 1];
    assert.equal(lastMainMsg.args[0].reset, true);
    assert.deepEqual(lastMainMsg.args[0].styles, []);

    mainMod.deactivate();
    assert.equal(env.ipcHandles.size, 0);
    assert.equal(env.settingsPages.length, 0);
    assert.equal(env.configListenerCount(), 0);
    assert.equal(env.windowListenerCount(), 0);
  });

  it("exposes frozen toolkit bridge and clears snippet/UI styles and globals on deactivate", async () => {
    const calls = [];
    const listeners = new Map();
    const toolkit = {
      invoke: async (channel, ...args) => {
        calls.push({ channel, args });
        if (channel === mainMod.STYLE_STUDIO_IPC_CHANNELS.getState) {
          return {
            config: { ...mainMod.DEFAULT_STYLE_CONFIG },
            snippets: [],
            snippetContents: {},
            styles: [
              { id: "y7nt-style-studio:vars", css: ":root { --y7nt-font-size: 15px; }", source: "vars" },
            ],
            warnings: [],
            reset: false,
          };
        }
        return { ok: true };
      },
      on: (channel, fn) => {
        listeners.set(channel, fn);
        return () => listeners.delete(channel);
      },
    };

    const api = rendererMod.createBridgeFromToolkit(toolkit);
    assert.equal(Object.isFrozen(api), true);

    await api.saveSnippet("a.css", ".a{}");
    await api.resetStyles();
    const unsub = api.onStylesUpdated(() => {});
    assert.equal(listeners.size, 1);
    unsub();
    assert.equal(listeners.size, 0);

    assert.deepEqual(
      calls.map((c) => c.channel),
      [
        mainMod.STYLE_STUDIO_IPC_CHANNELS.saveSnippet,
        mainMod.STYLE_STUDIO_IPC_CHANNELS.resetStyles,
      ],
    );

    const { doc, win } = createFakeDom();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = win;
    try {
      const ac = new AbortController();
      rendererMod.activate(toolkit, { signal: ac.signal });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(typeof win.__y7ntStyleStudioMount, "function");
      assert.equal(typeof win.__y7ntStyleStudioDispose, "function");
      assert.equal(doc.head.querySelectorAll('style[data-y7nt-plugin="y7nt-style-studio"]').length, 1);

      const container = doc.createElement("div");
      doc.body.appendChild(container);
      win.__y7ntStyleStudioMount(container);
      assert.equal(doc.head.querySelectorAll('style[data-y7nt-plugin="y7nt-style-studio"]').length, 2);

      rendererMod.deactivate();
      assert.equal(doc.head.querySelectorAll('style[data-y7nt-plugin="y7nt-style-studio"]').length, 0);
      assert.equal(doc.head.querySelectorAll("style[data-y7nt-style]").length, 0);
      assert.equal(win.__y7ntStyleStudioMount, undefined);
      assert.equal(win.__y7ntStyleStudioDispose, undefined);
      assert.equal(listeners.size, 0);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it("injects/updates/removes <style data-y7nt-style>, handles Ctrl+Shift+R, and mounts safe UI", async () => {
    const { doc, win } = createFakeDom();
    const updateListeners = new Set();
    let resetCalls = 0;

    let state = {
      config: { ...mainMod.DEFAULT_STYLE_CONFIG, accentColor: "#00aa88" },
      snippets: [
        { name: "a.css", sizeBytes: 10, updatedAt: 1, enabled: true, order: 0 },
      ],
      snippetContents: { "a.css": ".a { color: #0f0; }" },
      styles: [
        { id: "y7nt-style-studio:vars", css: ":root { --y7nt-font-size: 14px; }", source: "vars" },
        { id: "y7nt-style-studio:snippet:a.css", css: ".a { color: #0f0; }", source: "snippet", name: "a.css" },
      ],
      warnings: [],
      reset: false,
    };

    const bridge = {
      getState: async () => state,
      saveSnippet: async (name, content) => {
        state = {
          ...state,
          snippets: [...state.snippets, { name, sizeBytes: content.length, updatedAt: 2, enabled: false, order: 1 }],
          snippetContents: { ...state.snippetContents, [name]: content },
        };
        return { ok: true, state };
      },
      deleteSnippet: async () => ({ ok: true, state }),
      setSnippetEnabled: async () => ({ ok: true, state }),
      reorderSnippets: async () => ({ ok: true, state }),
      updateConfig: async (partial) => {
        state = { ...state, config: { ...state.config, ...partial } };
        return { ok: true, state };
      },
      resetStyles: async () => {
        resetCalls++;
        state = { ...state, styles: [], reset: true };
        return { ok: true, state };
      },
      onStylesUpdated: (fn) => {
        updateListeners.add(fn);
        return () => updateListeners.delete(fn);
      },
    };

    const disposeRuntime = rendererMod.installStyleStudioRuntime(doc, bridge, win);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.head.querySelectorAll("style[data-y7nt-style]").length, 2);

    // Update removes stale style element.
    rendererMod.applyStylePayloads(doc, [
      { id: "y7nt-style-studio:vars", css: ":root { --y7nt-font-size: 16px; }", source: "vars" },
    ]);
    const remaining = doc.head.querySelectorAll("style[data-y7nt-style]");
    assert.equal(remaining.length, 1);
    assert.match(remaining[0].textContent, /16px/);

    // Ctrl+Shift+R clears all styles immediately and invokes resetStyles.
    let prevented = false;
    win.dispatchEvent({
      type: "keydown",
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      key: "R",
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(resetCalls, 1);
    assert.equal(doc.head.querySelectorAll("style[data-y7nt-style]").length, 0);

    // Mount safe textContent-only UI panel.
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const ui = rendererMod.mountStyleStudioUI(container, bridge, doc);
    await ui.refresh();
    assert.equal(container.findAllByClass("y7ss-root").length, 1);
    assert.equal(container.findAllByClass("y7ss-snippet-item").length, 1);

    ui.dispose();
    assert.equal(container.findAllByClass("y7ss-root").length, 0);

    disposeRuntime();
    assert.equal(win.listenerCount("keydown"), 0);
    assert.equal(updateListeners.size, 0);
  });

  it("blocks hardened CSS bypass vectors, clears injected styles on dispose, and avoids duplicate updateConfig broadcast", async () => {
    const sanitized = mainMod.sanitizeSnippetCss([
      'a { background: url("//evil.example/a.png"); }',
      'b { background: url("file:///C:/secret.png"); }',
      'c { background: image-set("https://evil.example/b.png" 1x); }',
      '@import url("file:///etc/passwd");',
      '@import "./relative.css";',
      'd { background: \\75rl("https://evil.example/c.png"); }',
      'e { color: red; }',
    ].join("\n"));
    assert.equal(/evil\.example/i.test(sanitized), false);
    assert.equal(/file:\/\//i.test(sanitized), false);
    assert.equal(/relative\.css/i.test(sanitized), false);
    assert.ok(sanitized.includes("color: red"));

    const dataDir = join(workDir, "wave2-ss");
    const mock = createMockContext(dataDir);
    await mainMod.activate(mock.ctx, { ipcMain: mock.ipcMain });
    const beforeCount = mock.mainWin.sent.length;
    await mainMod.getActiveController().updateConfig({ fontSizePx: 16 });
    assert.equal(mock.mainWin.sent.length - beforeCount, 1, "updateConfig must not double-broadcast");

    mainMod.deactivate();
    const lastSent = mock.mainWin.sent[mock.mainWin.sent.length - 1];
    assert.equal(lastSent.args[0].reset, true);
    assert.deepEqual(lastSent.args[0].styles, []);
    assert.equal(mock.ctx.config.get().fontSizePx, 16, "dispose clear must not mutate saved config");
  });
});
