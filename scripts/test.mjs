/**
 * Strict repository compliance checks + runner for all `plugins/<dir>/test/<name>.test.mjs`.
 *
 * Enforces:
 * - Zero external runtime `dependencies` in root and plugin package.json files
 * - MIT / permissive licenses only (zero GPL / AGPL / LGPL)
 * - Zero forbidden binaries (.dll, .exe, .node, .so, .dylib, .asar)
 * - Valid Manifest vNext (`manifestVersion === 2`) for every plugin
 * - Zero forbidden legacy APIs (`sendSync`, `setInterval(`, `XMLHttpRequest`) in plugin source
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS_DIR = join(ROOT, "plugins");

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "release-assets"]);
const FORBIDDEN_BINARY_EXTENSIONS = new Set([
  ".dll",
  ".exe",
  ".node",
  ".so",
  ".dylib",
  ".asar",
]);
const COPYLEFT_RE = /\b(A?GPL|LGPL)(?:-[0-9.]+(?:-(?:only|or-later))?)?\b/i;

const FORBIDDEN_API_PATTERNS = [
  { name: "sendSync", re: /\bsendSync\b/ },
  { name: "setInterval(", re: /\bsetInterval\s*\(/ },
  { name: "XMLHttpRequest", re: /\bXMLHttpRequest\b/ },
  { name: "innerHTML", re: /\binnerHTML\b/ },
  { name: "outerHTML", re: /\bouterHTML\b/ },
  { name: "insertAdjacentHTML", re: /\binsertAdjacentHTML\b/ },
  { name: "eval(", re: /\beval\s*\(/ },
];

const SOURCE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

const errors = [];

function checkLicenseValue(value, label) {
  if (!value) return;
  if (typeof value === "string" && COPYLEFT_RE.test(value)) {
    errors.push(`Forbidden copyleft license "${value}" at ${label}`);
  } else if (typeof value === "object" && typeof value.type === "string" && COPYLEFT_RE.test(value.type)) {
    errors.push(`Forbidden copyleft license "${value.type}" at ${label}`);
  }
}

function stripJsComments(source) {
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    // Preserve string literals so regex/URLs inside strings don't confuse comment stripping
    if (ch === "\"" || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const sc = source[i];
        out += sc;
        if (sc === "\\" && i + 1 < len) {
          i++;
          out += source[i];
        } else if (sc === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function scanBinaries(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      scanBinaries(full);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (FORBIDDEN_BINARY_EXTENSIONS.has(ext)) {
        errors.push(`Forbidden binary artifact found: ${relative(ROOT, full)}`);
      }
    }
  }
}

function checkRootPackageAndLicense() {
  const pkgPath = join(ROOT, "package.json");
  if (!existsSync(pkgPath)) {
    errors.push("Missing root package.json");
  } else {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const deps = pkg.dependencies ?? {};
    if (Object.keys(deps).length > 0) {
      errors.push(`Root package.json must have zero runtime dependencies (found: ${Object.keys(deps).join(", ")})`);
    }
    checkLicenseValue(pkg.license, "package.json#license");
  }

  const licensePath = join(ROOT, "LICENSE");
  if (!existsSync(licensePath)) {
    errors.push("Missing root LICENSE file");
  } else {
    const text = readFileSync(licensePath, "utf8");
    if (!/\bMIT License\b/i.test(text)) {
      errors.push("Root LICENSE must be MIT License");
    }
  }

  const lockPath = join(ROOT, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    const packages = lock.packages ?? {};
    for (const [key, meta] of Object.entries(packages)) {
      if (!meta || typeof meta !== "object") continue;
      checkLicenseValue(meta.license, `package-lock.json#${key || "<root>"}`);
      if (Array.isArray(meta.licenses)) {
        for (const lic of meta.licenses) {
          checkLicenseValue(lic, `package-lock.json#${key || "<root>"}`);
        }
      }
    }
  }
}

function scanPluginSources(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      scanPluginSources(full);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      const stripped = stripJsComments(readFileSync(full, "utf8"));
      for (const pattern of FORBIDDEN_API_PATTERNS) {
        if (pattern.re.test(stripped)) {
          errors.push(`Forbidden API "${pattern.name}" found in ${relative(ROOT, full)}`);
        }
      }
    }
  }
}

function checkPluginsAndCollectTests() {
  const testFiles = [];
  if (!existsSync(PLUGINS_DIR)) return testFiles;

  const pluginDirs = readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const dirName of pluginDirs) {
    const pluginDir = join(PLUGINS_DIR, dirName);
    const manifestPath = join(pluginDir, "manifest.json");
    if (!existsSync(manifestPath)) {
      errors.push(`Missing manifest.json in plugins/${dirName}`);
      continue;
    }

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest.manifestVersion !== 2) {
      errors.push(`plugins/${dirName}/manifest.json must declare manifestVersion === 2`);
    }
    if (typeof manifest.id !== "string" || manifest.id.trim().length === 0) {
      errors.push(`plugins/${dirName}/manifest.json missing id`);
    }
    if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
      errors.push(`plugins/${dirName}/manifest.json missing name`);
    }
    if (typeof manifest.version !== "string" || manifest.version.trim().length === 0) {
      errors.push(`plugins/${dirName}/manifest.json missing version`);
    }
    if (!manifest.engines || typeof manifest.engines.y7nt !== "string") {
      errors.push(`plugins/${dirName}/manifest.json missing engines.y7nt`);
    }
    if (!Array.isArray(manifest.mode) || manifest.mode.length === 0) {
      errors.push(`plugins/${dirName}/manifest.json must declare non-empty mode array`);
    }
    if (!Array.isArray(manifest.platforms) || manifest.platforms.length === 0) {
      errors.push(`plugins/${dirName}/manifest.json must declare non-empty platforms array`);
    }
    if (!manifest.entry || typeof manifest.entry !== "object" || Object.keys(manifest.entry).length === 0) {
      errors.push(`plugins/${dirName}/manifest.json must declare non-empty entry object`);
    }
    checkLicenseValue(manifest.license, `plugins/${dirName}/manifest.json#license`);

    const pluginPkgPath = join(pluginDir, "package.json");
    if (existsSync(pluginPkgPath)) {
      const pluginPkg = JSON.parse(readFileSync(pluginPkgPath, "utf8"));
      const deps = pluginPkg.dependencies ?? {};
      if (Object.keys(deps).length > 0) {
        errors.push(
          `plugins/${dirName}/package.json must have zero runtime dependencies (found: ${Object.keys(deps).join(", ")})`,
        );
      }
      checkLicenseValue(pluginPkg.license, `plugins/${dirName}/package.json#license`);
    }

    scanPluginSources(join(pluginDir, "src"));

    const testDir = join(pluginDir, "test");
    if (existsSync(testDir)) {
      const files = readdirSync(testDir, { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.endsWith(".test.mjs"))
        .map((f) => join(testDir, f.name))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      testFiles.push(...files);
    }
  }

  return testFiles;
}

scanBinaries(ROOT);
checkRootPackageAndLicense();
const testFiles = checkPluginsAndCollectTests();

if (errors.length > 0) {
  console.error("[test] Compliance checks FAILED:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[test] Compliance checks PASSED.");

if (testFiles.length === 0) {
  console.log("[test] No plugin test files found under plugins/*/test/*.test.mjs.");
  process.exit(0);
}

console.log(`[test] Running ${testFiles.length} plugin test file(s)...`);
const res = spawnSync(process.execPath, ["--test", ...testFiles], {
  cwd: ROOT,
  stdio: "inherit",
});
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}
console.log(`[test] All ${testFiles.length} plugin test file(s) PASSED.`);
