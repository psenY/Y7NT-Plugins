import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { build as esbuild } from "esbuild";

const PLUGIN_DIR = resolve(import.meta.dirname, "..");
const SRC_DIR = join(PLUGIN_DIR, "src");
const MANIFEST_PATH = join(PLUGIN_DIR, "manifest.json");

let tempDir;
let qrMod;
let translateMod;
let quickSaveMod;
let mainMod;
let rendererMod;
let configMod;

async function bundleAndImport(entryFile, outName, format = "esm") {
  const outFile = join(tempDir, outName);
  await esbuild({
    entryPoints: [join(SRC_DIR, entryFile)],
    outfile: outFile,
    bundle: true,
    platform: "node",
    target: "node22",
    format,
    external: ["electron"],
    logLevel: "silent",
  });
  return import(pathToFileURL(outFile).href);
}

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "y7nt-utilities-test-"));
  configMod = await bundleAndImport("config.ts", "config.mjs");
  qrMod = await bundleAndImport("qr.ts", "qr.mjs");
  translateMod = await bundleAndImport("translate.ts", "translate.mjs");
  quickSaveMod = await bundleAndImport("quick-save.ts", "quick-save.mjs");
  mainMod = await bundleAndImport("main.ts", "main.mjs");
  // Ensure renderer.ts bundles cleanly for browser target
  const rendererOut = join(tempDir, "renderer.mjs");
  await esbuild({
    entryPoints: [join(SRC_DIR, "renderer.ts")],
    outfile: rendererOut,
    bundle: true,
    platform: "browser",
    target: "es2023",
    format: "esm",
    logLevel: "silent",
  });
  rendererMod = await import(pathToFileURL(rendererOut).href);
});

after(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function createMockContext(initialConfig, dataDir) {
  let current = { ...initialConfig };
  const changeListeners = new Set();
  const effects = [];
  const logs = [];
  const sentMessages = [];

  const mockWindow = {
    id: 1,
    webContentsId: 101,
    role: "main",
    url: "about:blank",
    title: "QQ",
    createdAt: Date.now(),
    isDestroyed: () => false,
    isVisible: () => true,
    send: (channel, ...args) => {
      sentMessages.push({ channel, args });
    },
  };

  const makeLogger = (scope) => ({
    debug: (message, meta) => logs.push({ level: "debug", scope, message, meta }),
    info: (message, meta) => logs.push({ level: "info", scope, message, meta }),
    warn: (message, meta) => logs.push({ level: "warn", scope, message, meta }),
    error: (message, meta) => logs.push({ level: "error", scope, message, meta }),
    child: (sub) => makeLogger(`${scope}:${sub}`),
    recent: () => [...logs],
  });

  const ctx = {
    manifest: JSON.parse(readFileSync(MANIFEST_PATH, "utf8")),
    mode: "gui",
    paths: {
      pluginDir: PLUGIN_DIR,
      dataDir,
      configDir: join(dataDir, "config"),
      cacheDir: join(dataDir, "cache"),
      logsDir: join(dataDir, "logs"),
      accountsDir: join(dataDir, "accounts"),
    },
    logger: makeLogger("y7nt-utilities"),
    config: {
      get: () => ({ ...current }),
      set: async (next) => {
        const prev = { ...current };
        current = { ...next };
        for (const fn of changeListeners) {
          fn({ ...current }, prev);
        }
      },
      patch: async (partial) => {
        const prev = { ...current };
        current = { ...current, ...partial };
        for (const fn of changeListeners) {
          fn({ ...current }, prev);
        }
        return { ...current };
      },
      onChange: (handler) => {
        changeListeners.add(handler);
        return () => {
          changeListeners.delete(handler);
        };
      },
    },
    services: {
      register: () => () => undefined,
      get: () => undefined,
      has: () => false,
      list: () => [],
    },
    electron: {
      preloads: {
        register: () => () => undefined,
        list: () => [],
        unregister: () => false,
        sync: () => undefined,
      },
      ipc: {
        observe: () => () => undefined,
        transform: () => () => undefined,
        emit: async () => ({ action: "pass" }),
      },
      registerScheme: () => () => undefined,
      listSchemes: () => [],
      listWindows: () => [mockWindow],
      getWindowsByRole: () => [mockWindow],
      onWindowCreated: () => () => undefined,
      onWindowDestroyed: () => () => undefined,
      registerSettingsPage: () => () => undefined,
    },
    native: {
      wrapper: undefined,
      engine: undefined,
      session: undefined,
      currentAccount: undefined,
      hub: {
        subscribe: () => () => undefined,
        subscribeService: () => () => undefined,
        dispatch: () => undefined,
        getSubscriberCount: () => 0,
        dispose: () => undefined,
      },
      getService: () => undefined,
      onLifecycle: () => () => undefined,
      isLoggedIn: () => false,
      listServices: () => [],
    },
    router: {
      authBasePath: "/auth",
      publicBasePath: "/public",
      pageBasePath: "/page",
      get: () => () => undefined,
      post: () => () => undefined,
      put: () => () => undefined,
      patch: () => () => undefined,
      delete: () => () => undefined,
      route: () => () => undefined,
      ws: () => () => undefined,
      static: () => () => undefined,
    },
    isolate: () => {
      throw new Error("not used");
    },
    effect: (dispose) => {
      effects.push(dispose);
      return dispose;
    },
    getMetrics: () => ({
      pluginId: "y7nt-utilities",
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
    logs,
    sentMessages,
    runEffectsLifo: async () => {
      const list = effects.splice(0, effects.length);
      for (let i = list.length - 1; i >= 0; i--) {
        await list[i]();
      }
    },
  };
}

function createMockIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    ipcMain: {
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
    },
  };
}

function startServer(handler) {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = http.createServer(handler);
    server.on("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function readRequestBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolvePromise(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectPromise);
  });
}

describe("manifest & source compliance", () => {
  it("declares valid Manifest vNext v2 with safe defaults and elevated network permission", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt-utilities");
    assert.equal(manifest.version, "1.1.0");
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.securityProfile, "safe");
    assert.equal(manifest.category, "utility");
    assert.deepEqual(manifest.replaces, ["qr_code", "deepl_plugin", "translate"]);
    assert.deepEqual(manifest.mode, ["gui"]);
    assert.deepEqual(manifest.platforms, ["win32", "linux", "darwin"]);
    assert.deepEqual(manifest.entry, {
      main: "./dist/main.cjs",
      renderer: "./dist/renderer.mjs",
    });
    assert.equal(existsSync(join(SRC_DIR, "preload.ts")), false);
    assert.deepEqual(manifest.ipcChannels, {
      invoke: [
        "y7nt-utilities:get-config",
        "y7nt-utilities:translate",
        "y7nt-utilities:open-qr-url",
        "y7nt-utilities:quick-save",
      ],
      events: ["y7nt-utilities:config-updated"],
    });
    assert.deepEqual(manifest.permissions, [
      "window:observe",
      "network:external",
      "fs:plugin-data",
    ]);
    assert.equal(manifest.configSchema.enableQrDecode.default, true);
    assert.equal(manifest.configSchema.enableTranslate.default, false);
    assert.equal(manifest.configSchema.translateProvider.default, "openai-compatible");
    assert.equal(manifest.configSchema.translateEndpoint.default, "");
    assert.equal(manifest.configSchema.translateApiKey.default, "");
    assert.equal(manifest.configSchema.translateApiKey.secret, true);
    assert.equal(manifest.configSchema.translateModel.default, "gpt-4o-mini");
    assert.equal(manifest.configSchema.targetLang.default, "zh-CN");
    assert.equal(manifest.configSchema.enableQuickSave.default, true);
  });

  it("contains zero forbidden APIs or DOM sinks in src/", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length >= 6);
    const forbidden = [
      /\bsendSync\b/,
      /\bsetInterval\s*\(/,
      /\bXMLHttpRequest\b/,
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\binsertAdjacentHTML\b/,
      /@ts-ignore/,
      /:\s*any\b/,
      /\bas\s+any\b/,
    ];
    for (const file of files) {
      const raw = readFileSync(join(SRC_DIR, file), "utf8");
      for (const re of forbidden) {
        assert.equal(re.test(raw), false, `Forbidden pattern ${re} matched in src/${file}`);
      }
    }
  });
});

describe("local QR decoder (qr.ts)", () => {
  it("decodes safe http/https URLs and plain text using mock BarcodeDetector with zero network calls", async () => {
    let seenFormats = null;
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      throw new Error("network must never be called");
    };

    try {
      class MockBarcodeDetector {
        static async getSupportedFormats() {
          return ["qr_code", "ean_13"];
        }
        constructor(options) {
          seenFormats = options?.formats;
        }
        async detect() {
          return [
            { rawValue: "https://example.com/hello?a=1", format: "qr_code" },
            { rawValue: "plain local text note", format: "qr_code" },
          ];
        }
      }

      const res = await qrMod.decodeQrLocal({}, { env: { BarcodeDetector: MockBarcodeDetector } });
      assert.equal(res.ok, true);
      assert.equal(res.found, true);
      assert.deepEqual(seenFormats, ["qr_code"]);
      assert.equal(res.results.length, 2);
      assert.equal(res.results[0].isUrlLike, true);
      assert.equal(res.results[0].isSafeUrl, true);
      assert.equal(res.results[0].safeUrl, "https://example.com/hello?a=1");
      assert.equal(res.results[1].isUrlLike, false);
      assert.equal(res.results[1].isSafeUrl, false);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("blocks malicious URL schemes from opening", async () => {
    const malicious = [
      "javascript:alert(1)",
      "JAVASCRIPT://%0aalert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
      "ftp://example.com/payload",
      "https://example.com/\ninjected",
    ];
    for (const url of malicious) {
      const check = qrMod.checkQrUrlForOpen(url);
      assert.equal(check.allowed, false, `Expected blocked URL: ${url}`);
    }

    class MockDetector {
      async detect() {
        return [{ rawValue: "javascript:alert(1)", format: "qr_code" }];
      }
    }
    const res = await qrMod.decodeQrLocal({}, { env: { BarcodeDetector: MockDetector } });
    assert.equal(res.ok, true);
    assert.equal(res.results[0].isUrlLike, true);
    assert.equal(res.results[0].isSafeUrl, false);
    assert.ok(res.results[0].blockedReason.startsWith("blocked-protocol:"));
  });

  it("returns graceful unavailable response when BarcodeDetector or qr_code is absent", async () => {
    const missing = await qrMod.decodeQrLocal({}, { env: {} });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "unavailable");

    class NoQrDetector {
      static async getSupportedFormats() {
        return ["ean_13"];
      }
      async detect() {
        return [];
      }
    }
    const unsupported = await qrMod.decodeQrLocal({}, { env: { BarcodeDetector: NoQrDetector } });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.reason, "unavailable");
  });

  it("handles disabled config and detector errors gracefully", async () => {
    const disabled = await qrMod.decodeQrLocal({}, { enabled: false, env: {} });
    assert.equal(disabled.ok, false);
    assert.equal(disabled.reason, "disabled");

    class BrokenDetector {
      async detect() {
        throw new Error("decoder boom");
      }
    }
    const failed = await qrMod.decodeQrLocal({}, { env: { BarcodeDetector: BrokenDetector } });
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, "decode-error");
    assert.match(failed.message, /decoder boom/);
  });
});

describe("on-demand translator (translate.ts)", () => {
  it("is disabled by default and performs zero network calls", async () => {
    let called = false;
    const res = await translateMod.translateText(
      "hello",
      { ...configMod.DEFAULT_UTILITIES_CONFIG },
      {
        fetchImpl: async () => {
          called = true;
          throw new Error("must not call fetch when disabled");
        },
      },
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, "disabled");
    assert.equal(called, false);
  });

  it("enforces https: for remote endpoints while allowing loopback http:", () => {
    assert.equal(translateMod.validateTranslateEndpoint("https://api.example.com/v1").ok, true);
    assert.equal(translateMod.validateTranslateEndpoint("http://127.0.0.1:8080/api").ok, true);
    assert.equal(translateMod.validateTranslateEndpoint("http://localhost:3000/translate").ok, true);
    assert.equal(translateMod.validateTranslateEndpoint("http://[::1]:9000/translate").ok, true);

    const rejected = [
      "http://api.example.com/v1",
      "http://192.168.1.5/translate",
      "http://127.0.0.1.evil.com/api",
      "http://localhost.evil.com/api",
      "file:///etc/passwd",
      "ftp://example.com/api",
      "https://user:pass@api.example.com/v1",
    ];
    for (const url of rejected) {
      const check = translateMod.validateTranslateEndpoint(url);
      assert.equal(check.ok, false, `Expected rejected endpoint: ${url}`);
    }
  });

  it("supports openai-compatible, deepl, and custom providers against local mock HTTP server", async () => {
    const received = [];
    const srv = await startServer(async (req, res) => {
      const raw = await readRequestBody(req);
      const body = JSON.parse(raw);
      received.push({ url: req.url, auth: req.headers.authorization, body });

      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/chat/completions") {
        res.end(JSON.stringify({ choices: [{ message: { content: "你好世界" } }] }));
        return;
      }
      if (req.url === "/v2/translate") {
        res.end(JSON.stringify({ translations: [{ text: "こんにちは" }] }));
        return;
      }
      if (req.url === "/custom") {
        res.end(JSON.stringify({ translatedText: "Bonjour" }));
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });

    try {
      const oaiRes = await translateMod.translateText("Hello world", {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "openai-compatible",
        translateEndpoint: `${srv.url}/v1`,
        translateApiKey: "sk-secret-oai-123",
        translateModel: "gpt-4o-mini",
        targetLang: "zh-CN",
      });
      assert.deepEqual(oaiRes, {
        ok: true,
        provider: "openai-compatible",
        targetLang: "zh-CN",
        translatedText: "你好世界",
      });

      const deeplRes = await translateMod.translateText("Hello", {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "deepl",
        translateEndpoint: srv.url,
        translateApiKey: "deepl-secret-456",
        targetLang: "zh-CN",
      });
      assert.equal(deeplRes.ok, true);
      assert.equal(deeplRes.translatedText, "こんにちは");

      const customRes = await translateMod.translateText("Hello", {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "custom",
        translateEndpoint: `${srv.url}/custom`,
        translateApiKey: "custom-secret-789",
        targetLang: "fr",
      });
      assert.equal(customRes.ok, true);
      assert.equal(customRes.translatedText, "Bonjour");

      assert.equal(received[0].url, "/v1/chat/completions");
      assert.equal(received[0].auth, "Bearer sk-secret-oai-123");
      assert.equal(received[0].body.model, "gpt-4o-mini");

      assert.equal(received[1].url, "/v2/translate");
      assert.equal(received[1].auth, "DeepL-Auth-Key deepl-secret-456");
      assert.equal(received[1].body.target_lang, "ZH-HANS");

      assert.equal(received[2].url, "/custom");
      assert.equal(received[2].auth, "Bearer custom-secret-789");
      assert.equal(received[2].body.text, "Hello");
    } finally {
      await srv.close();
    }
  });

  it("aborts timed-out requests cleanly", async () => {
    const srv = await startServer((_req, res) => {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.end("{}");
        }
      }, 500);
      res.on("close", () => clearTimeout(timer));
    });

    try {
      const res = await translateMod.translateText(
        "slow",
        {
          ...configMod.DEFAULT_UTILITIES_CONFIG,
          enableTranslate: true,
          translateProvider: "custom",
          translateEndpoint: `${srv.url}/custom`,
          translateApiKey: "super-secret-timeout-key",
        },
        { timeoutMs: 80 },
      );
      assert.equal(res.ok, false);
      assert.equal(res.reason, "timeout");
      assert.equal(res.message.includes("super-secret-timeout-key"), false);
    } finally {
      await srv.close();
    }
  });

  it("cancels response body on non-2xx and redacts API keys from errors", async () => {
    const secret = "sk-ultra-secret-token-xyz";
    let cancelled = false;

    const fakeFetch = async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      body: {
        cancel: async () => {
          cancelled = true;
        },
      },
    });

    const res = await translateMod.translateText(
      "secret test",
      {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "custom",
        translateEndpoint: "https://api.example.com/translate",
        translateApiKey: secret,
      },
      { fetchImpl: fakeFetch },
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, "http-error");
    assert.equal(res.status, 401);
    assert.equal(cancelled, true);
    assert.equal(JSON.stringify(res).includes(secret), false);

    // Network error echoing secret must also be redacted
    const leakingFetch = async () => {
      throw new Error(`upstream failed with Bearer ${secret}`);
    };
    const netRes = await translateMod.translateText(
      "secret test",
      {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "custom",
        translateEndpoint: "https://api.example.com/translate",
        translateApiKey: secret,
      },
      { fetchImpl: leakingFetch },
    );
    assert.equal(netRes.ok, false);
    assert.equal(netRes.reason, "network-error");
    assert.equal(netRes.message.includes(secret), false);
    assert.match(netRes.message, /\[REDACTED\]/);
  });

  it("enforces 1 MiB response size guard for content-length and streaming bodies", async () => {
    const oneMiB = 1024 * 1024;
    let clCancelled = false;

    const clFetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": String(oneMiB + 10) }),
      body: {
        cancel: async () => {
          clCancelled = true;
        },
      },
    });

    const clRes = await translateMod.translateText(
      "hi",
      {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "custom",
        translateEndpoint: "https://api.example.com/translate",
      },
      { fetchImpl: clFetch },
    );
    assert.equal(clRes.ok, false);
    assert.equal(clRes.reason, "response-too-large");
    assert.equal(clCancelled, true);

    const srv = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end("a".repeat(oneMiB + 1024));
    });
    try {
      const streamRes = await translateMod.translateText("hi", {
        ...configMod.DEFAULT_UTILITIES_CONFIG,
        enableTranslate: true,
        translateProvider: "custom",
        translateEndpoint: `${srv.url}/big`,
      });
      assert.equal(streamRes.ok, false);
      assert.equal(streamRes.reason, "response-too-large");
    } finally {
      await srv.close();
    }
  });
});

describe("safe quick-save (quick-save.ts)", () => {
  it("sanitizes traversal, control chars, forbidden chars, and Windows reserved names", () => {
    const t1 = quickSaveMod.sanitizeSaveFilename("../../etc/evil\0name.png");
    assert.equal(t1.ok, true);
    assert.equal(t1.filename, "evilname.png");

    const t2 = quickSaveMod.sanitizeSaveFilename("..\\..\\Windows\\System32\\CON.png");
    assert.equal(t2.ok, true);
    assert.equal(t2.filename, "_CON.png");

    const t3 = quickSaveMod.sanitizeSaveFilename("nul.jpg");
    assert.equal(t3.ok, true);
    assert.equal(t3.filename, "_nul.jpg");

    const t4 = quickSaveMod.sanitizeSaveFilename("COM1.webp");
    assert.equal(t4.ok, true);
    assert.equal(t4.filename, "_COM1.webp");

    const t5 = quickSaveMod.sanitizeSaveFilename("a<b>c:d|e?f*.gif");
    assert.equal(t5.ok, true);
    assert.equal(t5.filename.includes("<"), false);
    assert.equal(t5.filename.includes(":"), false);
    assert.equal(t5.filename.endsWith(".gif"), true);

    const noExt = quickSaveMod.sanitizeSaveFilename("sticker_42", ".webp");
    assert.equal(noExt.ok, true);
    assert.equal(noExt.filename, "sticker_42.webp");
  });

  it("rejects disallowed extensions and traversal-only names", () => {
    for (const bad of ["malware.exe", "script.bat", "xss.html", "vector.svg", "photo.png.exe", "run.sh"]) {
      const res = quickSaveMod.sanitizeSaveFilename(bad);
      assert.equal(res.ok, false, `Expected rejected filename: ${bad}`);
      assert.equal(res.reason, "disallowed-extension");
    }
    const dotDot = quickSaveMod.sanitizeSaveFilename("../..");
    assert.equal(dotDot.ok, false);
  });

  it("writes atomically, leaves zero temp files, avoids collisions, and enforces 20 MiB cap", async () => {
    const saveDir = join(tempDir, "saved-images");
    const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const first = await quickSaveMod.quickSaveImage({
      targetDir: saveDir,
      filename: "../subdir/cute.png",
      data: payload,
    });
    assert.equal(first.ok, true);
    assert.equal(first.filename, "cute.png");
    assert.deepEqual(new Uint8Array(readFileSync(first.filePath)), payload);

    const second = await quickSaveMod.quickSaveImage({
      targetDir: saveDir,
      filename: "cute.png",
      data: payload,
    });
    assert.equal(second.ok, true);
    assert.equal(second.filename, "cute-1.png");

    const entries = readdirSync(saveDir);
    assert.deepEqual(entries.sort(), ["cute-1.png", "cute.png"]);

    const empty = await quickSaveMod.quickSaveImage({
      targetDir: saveDir,
      filename: "empty.png",
      data: new Uint8Array(0),
    });
    assert.equal(empty.ok, false);
    assert.equal(empty.reason, "empty-data");

    const oversized = new Uint8Array(quickSaveMod.MAX_QUICK_SAVE_BYTES + 1);
    const tooBig = await quickSaveMod.quickSaveImage({
      targetDir: saveDir,
      filename: "huge.png",
      data: oversized,
    });
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.reason, "too-large");
  });

  it("refuses to overwrite a symlink target when symlinks are supported", async () => {
    const saveDir = join(tempDir, "symlink-test");
    const victimPath = join(tempDir, "victim.txt");
    writeFileSync(victimPath, "keep-me", "utf8");
    const linkPath = join(saveDir, "link.png");

    let created = false;
    try {
      await quickSaveMod.quickSaveImage({
        targetDir: saveDir,
        filename: "seed.png",
        data: new Uint8Array([1, 2, 3]),
      });
      symlinkSync(victimPath, linkPath);
      created = true;
    } catch {
      // Windows without developer mode / symlink privilege may reject symlink creation.
    }

    if (created) {
      const res = await quickSaveMod.quickSaveImage({
        targetDir: saveDir,
        filename: "link.png",
        data: new Uint8Array([9, 8, 7]),
        overwrite: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.reason, "symlink-target");
      assert.equal(readFileSync(victimPath, "utf8"), "keep-me");
    }
  });

  it("refuses to save into a symlinked targetDir when symlinks are supported", async () => {
    const realDir = join(tempDir, "real-save-dir");
    const linkDir = join(tempDir, "link-save-dir");
    let created = false;
    try {
      mkdirSync(realDir, { recursive: true });
      symlinkSync(realDir, linkDir, "dir");
      created = true;
    } catch {
      // Windows without symlink privilege may reject symlink creation.
    }
    if (created) {
      const res = await quickSaveMod.quickSaveImage({
        targetDir: linkDir,
        filename: "pic.png",
        data: new Uint8Array([1, 2, 3]),
      });
      assert.equal(res.ok, false);
      assert.equal(res.reason, "symlink-target");
    }
  });
});

describe("main/preload lifecycle", () => {
  it("keeps translate unregistered by default, never leaks apiKey, and cleans up on deactivate", async () => {
    const dataDir = join(tempDir, "lifecycle-data");
    const { ipcMain, handlers } = createMockIpcMain();
    const openedUrls = [];
    const secretKey = "sk-main-only-secret-999";

    const srv = await startServer(async (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ translatedText: "已翻译" }));
    });

    try {
      const { ctx, logs, sentMessages, runEffectsLifo } = createMockContext(
        {
          ...configMod.DEFAULT_UTILITIES_CONFIG,
          translateApiKey: secretKey,
          translateEndpoint: `${srv.url}/custom`,
          translateProvider: "custom",
        },
        dataDir,
      );

      const handle = mainMod.mountUtilitiesMain(ctx, {
        electron: {
          ipcMain,
          shell: {
            openExternal: async (url) => {
              openedUrls.push(url);
            },
          },
        },
      });

      // Default: translate disabled -> no translate handler registered.
      assert.equal(handlers.has("y7nt-utilities:get-config"), true);
      assert.equal(handlers.has("y7nt-utilities:open-qr-url"), true);
      assert.equal(handlers.has("y7nt-utilities:quick-save"), true);
      assert.equal(handlers.has("y7nt-utilities:translate"), false);

      // get-config must redact translateApiKey
      const publicCfg = await handlers.get("y7nt-utilities:get-config")({});
      assert.equal("translateApiKey" in publicCfg, false);
      assert.equal(publicCfg.hasApiKey, true);
      assert.equal(JSON.stringify(publicCfg).includes(secretKey), false);

      // QR URL opener allows https and blocks javascript:
      const okOpen = await handlers.get("y7nt-utilities:open-qr-url")({}, "https://example.com");
      assert.equal(okOpen.ok, true);
      assert.deepEqual(openedUrls, ["https://example.com/"]);

      const badOpen = await handlers.get("y7nt-utilities:open-qr-url")({}, "javascript:alert(1)");
      assert.equal(badOpen.ok, false);
      assert.deepEqual(openedUrls, ["https://example.com/"]);

      // Quick-save IPC writes safely inside dataDir/saved
      const saved = await handlers.get("y7nt-utilities:quick-save")(
        {},
        { filename: "../../escape.png", data: new Uint8Array([1, 2, 3, 4]) },
      );
      assert.equal(saved.ok, true);
      assert.equal(saved.filename, "escape.png");
      assert.equal(saved.filePath.startsWith(join(dataDir, "saved")), true);

      // Enable translate via config.onChange -> registers handler and sends redacted update
      await ctx.config.patch({ enableTranslate: true });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(handlers.has("y7nt-utilities:translate"), true);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].channel, "y7nt-utilities:config-updated");
      assert.equal("translateApiKey" in sentMessages[0].args[0], false);

      const trRes = await handlers.get("y7nt-utilities:translate")({}, "Hello");
      assert.equal(trRes.ok, true);
      assert.equal(trRes.translatedText, "已翻译");

      // Secret must never appear in any log entry
      assert.equal(JSON.stringify(logs).includes(secretKey), false);

      // Teardown removes all IPC handlers
      await runEffectsLifo();
      await handle.dispose();
      assert.equal(handlers.size, 0);
    } finally {
      await srv.close();
    }
  });

  it("exposes frozen async-only toolkit bridge that blocks unsafe QR URLs before IPC and cleans up on abort", async () => {
    const calls = [];
    const listeners = new Map();
    const toolkit = {
      invoke: async (channel, ...args) => {
        calls.push({ channel, args });
        if (channel === "y7nt-utilities:get-config") {
          return {
            enableQrDecode: true,
            enableTranslate: false,
            translateProvider: "openai-compatible",
            translateEndpoint: "",
            hasApiKey: true,
            translateApiKey: "should-be-stripped",
            translateModel: "gpt-4o-mini",
            targetLang: "zh-CN",
            enableQuickSave: true,
          };
        }
        return { ok: true, url: args[0] };
      },
      on: (channel, fn) => {
        listeners.set(channel, fn);
        return () => listeners.delete(channel);
      },
    };

    const bridge = rendererMod.createBridgeFromToolkit(toolkit);
    assert.equal(Object.isFrozen(bridge), true);

    const cfg = await bridge.getConfig();
    assert.equal("translateApiKey" in cfg, false);
    assert.equal(cfg.hasApiKey, true);

    const blocked = await bridge.openQrUrl("javascript:alert(1)");
    assert.equal(blocked.ok, false);
    assert.equal(calls.filter((c) => c.channel === "y7nt-utilities:open-qr-url").length, 0);

    const allowed = await bridge.openQrUrl("https://example.com");
    assert.equal(allowed.ok, true);
    assert.equal(calls.filter((c) => c.channel === "y7nt-utilities:open-qr-url").length, 1);

    // AbortSignal clean teardown check on mountUtilitiesRenderer
    const docListeners = new Map();
    const winListeners = new Map();
    const fakeDoc = {
      addEventListener: (t, fn) => docListeners.set(t, fn),
      removeEventListener: (t, fn) => { if (docListeners.get(t) === fn) docListeners.delete(t); },
      body: { appendChild: () => {} },
    };
    const fakeWin = {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: (t, fn) => winListeners.set(t, fn),
      removeEventListener: (t, fn) => { if (winListeners.get(t) === fn) winListeners.delete(t); },
    };
    const ac = new AbortController();
    rendererMod.mountUtilitiesRenderer({ bridge, doc: fakeDoc, win: fakeWin, signal: ac.signal });
    assert.equal(docListeners.size, 5);
    assert.equal(winListeners.size, 1);
    assert.equal(listeners.size, 1);

    ac.abort();
    assert.equal(docListeners.size, 0);
    assert.equal(winListeners.size, 0);
    assert.equal(listeners.size, 0);
  });
});
