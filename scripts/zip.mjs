/**
 * Pure-Node deterministic ZIP builder (method 0 / STORE) and SHA-256 helpers.
 *
 * Guarantees byte-identical archives across Windows and POSIX hosts:
 * - Sorted UTF-8 entry paths (code-unit order, `/` separators)
 * - Fixed DOS timestamp (1980-01-01 00:00:00)
 * - Fixed Unix external file attributes (0o100644)
 * - Built-in `zlib.crc32` (with IEEE CRC-32 fallback for Node 22.0–22.1)
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import zlib from "node:zlib";

// Fixed DOS epoch: 1980-01-01 00:00:00
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = 0x0021;
const UTF8_FLAG = 0x0800;
const UNIX_FILE_MODE = (0o100644 << 16) >>> 0;
const VERSION_MADE_BY_UNIX = 0x0314;
const VERSION_NEEDED = 20;
const MAX_UINT32 = 0xffffffff;

let crcTable;
function fallbackCrc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Computes unsigned 32-bit CRC-32 checksum using `zlib.crc32` when available.
 * @param {Uint8Array} data
 * @returns {number}
 */
export function computeCrc32(data) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(data) >>> 0;
  }
  return fallbackCrc32(data);
}

/**
 * Normalizes a ZIP entry path to forward slashes and rejects traversal/absolute paths.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeZipPath(rawPath) {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.length === 0) {
    throw new Error("ZIP entry path must not be empty");
  }
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`ZIP entry path must be relative: ${rawPath}`);
  }
  const parts = normalized.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw new Error(`Invalid ZIP entry path segment in: ${rawPath}`);
    }
  }
  return parts.join("/");
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Builds a deterministic ZIP archive (method 0 / STORE) from `{ name, data }` entries.
 * @param {Array<{ name: string; data: Uint8Array | Buffer }>} entries
 * @returns {Buffer}
 */
export function createDeterministicZip(entries) {
  const normalized = entries.map((entry) => ({
    name: normalizeZipPath(entry.name),
    data: Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength),
  }));

  normalized.sort((a, b) => compareCodeUnits(a.name, b.name));

  const seen = new Set();
  for (const entry of normalized) {
    if (seen.has(entry.name)) {
      throw new Error(`Duplicate ZIP entry path: ${entry.name}`);
    }
    seen.add(entry.name);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of normalized) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const size = entry.data.length;
    if (size > MAX_UINT32 || offset > MAX_UINT32 || nameBuf.length > 0xffff) {
      throw new Error(`ZIP entry exceeds standard 32-bit ZIP limits: ${entry.name}`);
    }
    const crc = computeCrc32(entry.data);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(0, 8); // compression method: STORE (0)
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, entry.data);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(VERSION_MADE_BY_UNIX, 4);
    centralHeader.writeUInt16LE(VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(0, 10); // compression method: STORE (0)
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(UNIX_FILE_MODE, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDir = Buffer.concat(centralParts);
  const entryCount = normalized.length;
  if (entryCount > 0xffff || centralDir.length > MAX_UINT32 || offset > MAX_UINT32) {
    throw new Error("ZIP archive exceeds standard 32-bit ZIP limits");
  }

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Returns lowercase hex SHA-256 digest of a buffer or Uint8Array.
 * @param {Uint8Array | Buffer} data
 * @returns {string}
 */
export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Returns lowercase hex SHA-256 digest of a file on disk.
 * @param {string} filePath
 * @returns {string}
 */
export function sha256File(filePath) {
  return sha256Hex(readFileSync(filePath));
}
