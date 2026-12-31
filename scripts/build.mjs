/**
 * Builds every plugin under `plugins/<dir>/manifest.json` with esbuild,
 * packages deterministic stored-method ZIP archives into `release-assets/`,
 * writes `release-assets/checksums.txt`, and generates root `registry.json`.
 *
 * Works cleanly even when `plugins/` does not exist or is empty.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import { createDeterministicZip, sha256Hex } from "./zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS_DIR = join(ROOT, "plugins");
const RELEASE_ASSETS_DIR = join(ROOT, "release-assets");
const REGISTRY_PATH = join(ROOT, "registry.json");

const ROOT_PKG_PATH = join(ROOT, "package.json");
const DEFAULT_RELEASE_TAG = (() => {
  if (existsSync(ROOT_PKG_PATH)) {
    const pkg = JSON.parse(readFileSync(ROOT_PKG_PATH, "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return `v${pkg.version.trim()}`;
    }
  }
  return "v0.0.0";
})();
const REPO_RELEASE_BASE = "https://github.com/psenY/Y7NT-Plugins/releases/download";

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const SAFE_PERMISSIONS = new Set([
  "fs:plugin-data",
  "storage:global",
  "window:observe",
  "preload:register",
  "scheme:register",
  "ipc:observe",
]);

const KERNEL_PERMISSIONS = new Set([
  "native:read",
  "native:listener",
  "native:service",
]);

function parseReleaseTag() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--release-tag" && args[i + 1]) {
      return args[i + 1];
    }
    if (args[i].startsWith("--release-tag=")) {
      return args[i].slice("--release-tag=".length);
    }
  }
  return process.env.RELEASE_TAG || DEFAULT_RELEASE_TAG;
}

function getGeneratedAt() {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/.test(epoch)) {
    return new Date(Number(epoch) * 1000).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Mirrors `@y7nt/sdk` `classifyManifestTier`:
 * - `securityProfile === "bot"` or any kernel permission -> `"kernel"`
 * - Any known elevated permission OR unknown custom permission -> `"elevated"`
 * - Otherwise -> `"safe"`
 */
function deriveTier(permissions, securityProfile) {
  if (securityProfile === "bot") {
    return "kernel";
  }
  let highest = "safe";
  for (const perm of permissions) {
    if (KERNEL_PERMISSIONS.has(perm)) {
      return "kernel";
    }
    if (!SAFE_PERMISSIONS.has(perm)) {
      highest = "elevated";
    }
  }
  return highest;
}

function resolveOutFile(pluginDir, entryKey, manifestEntry, fallbackName) {
  if (typeof manifestEntry === "string" && manifestEntry.length > 0) {
    const clean = manifestEntry.replace(/\\/g, "/").replace(/^\.\//, "");
    if (clean.startsWith("dist/") && !clean.includes("..")) {
      return join(pluginDir, clean);
    }
  }
  return join(pluginDir, "dist", `${fallbackName}.js`);
}

function pickFormat(outFile, pluginType, entryKey) {
  if (outFile.endsWith(".cjs")) return "cjs";
  if (outFile.endsWith(".mjs")) return "esm";
  if (entryKey === "renderer" && outFile.endsWith(".iife.js")) return "iife";
  if (entryKey === "renderer") return "esm";
  return pluginType === "commonjs" ? "cjs" : "esm";
}

function collectFilesRecursively(baseDir, currentDir, zipPrefix, out) {
  if (!existsSync(currentDir)) return;
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(baseDir, fullPath, zipPrefix, out);
    } else if (entry.isFile()) {
      const rel = relative(baseDir, fullPath).replace(/\\/g, "/");
      const name = zipPrefix ? `${zipPrefix}/${rel}` : rel;
      out.push({ name, data: readFileSync(fullPath) });
    }
  }
}

function validateManifest(manifest, dirName) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error(`plugins/${dirName}/manifest.json must be a JSON object`);
  }
  if (manifest.manifestVersion !== 2) {
    throw new Error(`plugins/${dirName}/manifest.json must declare "manifestVersion": 2`);
  }
  if (typeof manifest.id !== "string" || !ID_RE.test(manifest.id)) {
    throw new Error(`plugins/${dirName}/manifest.json has invalid id: ${String(manifest.id)}`);
  }
  if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
    throw new Error(`plugins/${dirName}/manifest.json is missing a valid name`);
  }
  if (typeof manifest.version !== "string" || !SEMVER_RE.test(manifest.version)) {
    throw new Error(
      `plugins/${dirName}/manifest.json has invalid semver version: ${String(manifest.version)}`,
    );
  }
}

async function buildPlugin(dirName, releaseBaseUrl) {
  const pluginDir = join(PLUGINS_DIR, dirName);
  const manifestPath = join(pluginDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  validateManifest(manifest, dirName);

  const pluginPkgPath = join(pluginDir, "package.json");
  let pluginPkgType = "module";
  if (existsSync(pluginPkgPath)) {
    const pluginPkg = JSON.parse(readFileSync(pluginPkgPath, "utf8"));
    if (pluginPkg.type === "commonjs" || pluginPkg.type === "module") {
      pluginPkgType = pluginPkg.type;
    }
  }

  const distDir = join(pluginDir, "dist");
  rmSync(distDir, { recursive: true, force: true });

  const entrySpec = manifest.entry && typeof manifest.entry === "object" ? manifest.entry : {};
  const candidates = [
    { key: "main", src: "main.ts", platform: "node", target: "node22" },
    { key: "preload", src: "preload.ts", platform: "node", target: "node22" },
    { key: "renderer", src: "renderer.ts", platform: "browser", target: "es2023" },
    { key: "index", src: "index.ts", platform: "node", target: "node22" },
  ];

  let compiledCount = 0;
  for (const candidate of candidates) {
    const srcPath = join(pluginDir, "src", candidate.src);
    if (!existsSync(srcPath)) continue;

    const manifestEntry = candidate.key === "index" ? entrySpec.main : entrySpec[candidate.key];
    const outFile = resolveOutFile(pluginDir, candidate.key, manifestEntry, candidate.key);
    mkdirSync(dirname(outFile), { recursive: true });

    const format = pickFormat(outFile, pluginPkgType, candidate.key);
    await esbuild({
      entryPoints: [srcPath],
      outfile: outFile,
      bundle: true,
      minify: false,
      sourcemap: false,
      platform: candidate.platform,
      target: candidate.target,
      format,
      external: ["electron"],
      logLevel: "warning",
    });
    compiledCount++;
  }

  const zipEntries = [];
  for (const topFile of ["manifest.json", "README.md", "LICENSE", "package.json"]) {
    const full = join(pluginDir, topFile);
    if (existsSync(full)) {
      zipEntries.push({ name: topFile, data: readFileSync(full) });
    }
  }
  collectFilesRecursively(distDir, distDir, "dist", zipEntries);
  collectFilesRecursively(join(pluginDir, "assets"), join(pluginDir, "assets"), "assets", zipEntries);

  const archiveName = `${manifest.id}-${manifest.version}.zip`;
  const archivePath = join(RELEASE_ASSETS_DIR, archiveName);
  const zipBuffer = createDeterministicZip(zipEntries);
  writeFileSync(archivePath, zipBuffer);

  const sha256 = sha256Hex(zipBuffer);
  const sizeBytes = zipBuffer.length;
  const permissions = Array.isArray(manifest.permissions)
    ? [...new Set(manifest.permissions.filter((p) => typeof p === "string"))]
    : [];
  const securityProfile = manifest.securityProfile === "bot" ? "bot" : "safe";
  const tier = deriveTier(permissions, securityProfile);
  const category =
    typeof manifest.category === "string" && manifest.category.length > 0
      ? manifest.category
      : "utility";
  const replaces = Array.isArray(manifest.replaces)
    ? [...new Set(manifest.replaces.filter((r) => typeof r === "string"))]
    : [];

  console.log(
    `[build] ${manifest.id}@${manifest.version}: ${compiledCount} bundle(s), ${sizeBytes} bytes, sha256=${sha256.slice(0, 12)}...`,
  );

  return {
    checksumLine: `${sha256}  ${archiveName}`,
    registryEntry: {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: typeof manifest.description === "string" ? manifest.description : "",
      ...(typeof manifest.author === "string" && manifest.author.trim().length > 0
        ? { author: manifest.author.trim() }
        : {}),
      ...(typeof manifest.license === "string" && manifest.license.trim().length > 0
        ? { license: manifest.license.trim() }
        : {}),
      ...(typeof manifest.homepage === "string" && manifest.homepage.trim().length > 0
        ? { homepage: manifest.homepage.trim() }
        : {}),
      category,
      securityProfile,
      tier,
      permissions,
      replaces,
      zipUrl: `${releaseBaseUrl}/${archiveName}`,
      sha256,
      sizeBytes,
    },
  };
}

async function main() {
  const releaseTag = parseReleaseTag();
  const releaseBaseUrl = `${REPO_RELEASE_BASE}/${releaseTag}`;

  rmSync(RELEASE_ASSETS_DIR, { recursive: true, force: true });
  mkdirSync(RELEASE_ASSETS_DIR, { recursive: true });

  const pluginDirs = existsSync(PLUGINS_DIR)
    ? readdirSync(PLUGINS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(PLUGINS_DIR, d.name, "manifest.json")))
        .map((d) => d.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];

  const seenIds = new Set();
  const checksumLines = [];
  const registryPlugins = [];

  for (const dirName of pluginDirs) {
    const result = await buildPlugin(dirName, releaseBaseUrl);
    if (seenIds.has(result.registryEntry.id)) {
      throw new Error(`Duplicate plugin id detected: ${result.registryEntry.id}`);
    }
    seenIds.add(result.registryEntry.id);
    checksumLines.push(result.checksumLine);
    registryPlugins.push(result.registryEntry);
  }

  const checksumsContent = checksumLines.length > 0 ? `${checksumLines.join("\n")}\n` : "";
  writeFileSync(join(RELEASE_ASSETS_DIR, "checksums.txt"), checksumsContent, "utf8");

  const registry = {
    schemaVersion: 1,
    generatedAt: getGeneratedAt(),
    releaseBaseUrl,
    plugins: registryPlugins,
  };
  writeFileSync(REGISTRY_PATH, `${JSON.stringify(registry, null, 2)}\n`, "utf8");

  console.log(
    `[build] Done: ${registryPlugins.length} plugin(s), releaseBaseUrl=${releaseBaseUrl}`,
  );
}

main().catch((err) => {
  console.error(`[build] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
