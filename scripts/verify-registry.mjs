/**
 * Verifies that `registry.json` matches every archive in `release-assets/*.zip`
 * (SHA-256 digest, exact byte size, URL format) and `release-assets/checksums.txt`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256File } from "./zip.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_ASSETS_DIR = join(ROOT, "release-assets");
const REGISTRY_PATH = join(ROOT, "registry.json");
const CHECKSUMS_PATH = join(RELEASE_ASSETS_DIR, "checksums.txt");

const SHA256_RE = /^[0-9a-f]{64}$/;
const VALID_TIERS = new Set(["safe", "elevated", "kernel"]);

const errors = [];

if (!existsSync(REGISTRY_PATH)) {
  console.error("[verify:registry] FAILED: Missing registry.json (run npm run build first).");
  process.exit(1);
}

const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
if (registry.schemaVersion !== 1) {
  errors.push(`Expected schemaVersion 1, got ${String(registry.schemaVersion)}`);
}
if (typeof registry.generatedAt !== "string" || Number.isNaN(Date.parse(registry.generatedAt))) {
  errors.push(`Invalid generatedAt timestamp: ${String(registry.generatedAt)}`);
}
if (typeof registry.releaseBaseUrl !== "string" || !registry.releaseBaseUrl.startsWith("https://")) {
  errors.push(`releaseBaseUrl must be an https:// URL: ${String(registry.releaseBaseUrl)}`);
}
if (!Array.isArray(registry.plugins)) {
  errors.push("registry.plugins must be an array");
}

const expectedChecksums = new Map();
const expectedArchives = new Set();

if (Array.isArray(registry.plugins)) {
  for (const [idx, entry] of registry.plugins.entries()) {
    const label = entry?.id ? `plugin "${entry.id}"` : `plugins[${idx}]`;
    for (const field of ["id", "name", "version", "category", "securityProfile", "zipUrl", "sha256"]) {
      if (typeof entry?.[field] !== "string" || entry[field].length === 0) {
        errors.push(`${label} missing string field "${field}"`);
      }
    }
    if (typeof entry?.description !== "string") {
      errors.push(`${label} missing string field "description"`);
    }
    for (const optField of ["author", "license", "homepage"]) {
      if (entry?.[optField] !== undefined && (typeof entry[optField] !== "string" || entry[optField].length === 0)) {
        errors.push(`${label} optional field "${optField}" must be a non-empty string`);
      }
    }
    if (!VALID_TIERS.has(entry?.tier)) {
      errors.push(`${label} has invalid tier "${String(entry?.tier)}"`);
    }
    if (!Array.isArray(entry?.permissions)) {
      errors.push(`${label} permissions must be an array`);
    }
    if (!Array.isArray(entry?.replaces)) {
      errors.push(`${label} replaces must be an array`);
    }
    if (!SHA256_RE.test(entry?.sha256 ?? "")) {
      errors.push(`${label} has invalid sha256 digest "${String(entry?.sha256)}"`);
    }
    if (!Number.isInteger(entry?.sizeBytes) || entry.sizeBytes < 0) {
      errors.push(`${label} has invalid sizeBytes "${String(entry?.sizeBytes)}"`);
    }

    const archiveName = `${entry.id}-${entry.version}.zip`;
    if (expectedArchives.has(archiveName)) {
      errors.push(`Duplicate archive entry in registry.json: ${archiveName}`);
    }
    expectedArchives.add(archiveName);

    const expectedUrl = `${registry.releaseBaseUrl}/${archiveName}`;
    if (entry.zipUrl !== expectedUrl) {
      errors.push(`${label} zipUrl mismatch: "${entry.zipUrl}" !== "${expectedUrl}"`);
    }

    const archivePath = join(RELEASE_ASSETS_DIR, archiveName);
    if (!existsSync(archivePath)) {
      errors.push(`${label} archive missing: release-assets/${archiveName}`);
      continue;
    }

    const actualSize = statSync(archivePath).size;
    if (actualSize !== entry.sizeBytes) {
      errors.push(`${label} size mismatch: disk=${actualSize} vs registry=${entry.sizeBytes}`);
    }
    const actualSha = sha256File(archivePath);
    if (actualSha !== entry.sha256) {
      errors.push(`${label} sha256 mismatch: disk=${actualSha} vs registry=${entry.sha256}`);
    }
    expectedChecksums.set(archiveName, actualSha);
  }
}

if (existsSync(RELEASE_ASSETS_DIR)) {
  const actualZips = readdirSync(RELEASE_ASSETS_DIR).filter((name) => name.endsWith(".zip"));
  for (const zipName of actualZips) {
    if (!expectedArchives.has(zipName)) {
      errors.push(`Unindexed archive found in release-assets/: ${zipName}`);
    }
  }
} else if (expectedArchives.size > 0) {
  errors.push("Missing release-assets/ directory");
}

if (existsSync(CHECKSUMS_PATH)) {
  const lines = readFileSync(CHECKSUMS_PATH, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const actualMap = new Map();
  for (const line of lines) {
    const match = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
    if (!match) {
      errors.push(`Malformed line in release-assets/checksums.txt: "${line}"`);
      continue;
    }
    actualMap.set(match[2], match[1]);
  }
  if (actualMap.size !== expectedChecksums.size) {
    errors.push(
      `checksums.txt entry count (${actualMap.size}) does not match registry (${expectedChecksums.size})`,
    );
  }
  for (const [name, sha] of expectedChecksums.entries()) {
    if (actualMap.get(name) !== sha) {
      errors.push(`checksums.txt mismatch for ${name}: file=${actualMap.get(name)} vs expected=${sha}`);
    }
  }
} else {
  errors.push("Missing release-assets/checksums.txt");
}

if (errors.length > 0) {
  console.error("[verify:registry] FAILED:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `[verify:registry] PASSED: ${expectedArchives.size} archive(s) verified against registry.json and checksums.txt.`,
);
