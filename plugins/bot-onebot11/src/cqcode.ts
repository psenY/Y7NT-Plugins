/**
 * MIT License — Bidirectional OneBot v11 CQ code parser & serializer (clean-room).
 *
 * Exact escaping per OneBot v11 specification:
 * - Text nodes: `&` -> `&amp;`, `[` -> `&#91;`, `]` -> `&#93;`
 * - Parameter values: `&` -> `&amp;`, `[` -> `&#91;`, `]` -> `&#93;`, `,` -> `&#44;`
 */

import type { CqParamValue, OneBotSegment } from "./types.js";

const CQ_TYPE_RE = /^[a-zA-Z0-9._-]+$/;

export function escapeCqText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/\[/g, "&#91;")
    .replace(/\]/g, "&#93;");
}

export function escapeCqParam(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/\[/g, "&#91;")
    .replace(/\]/g, "&#93;")
    .replace(/,/g, "&#44;");
}

export function unescapeCqText(text: string): string {
  return text
    .replace(/&#91;/g, "[")
    .replace(/&#93;/g, "]")
    .replace(/&amp;/g, "&");
}

export function unescapeCqParam(value: string): string {
  return value
    .replace(/&#44;/g, ",")
    .replace(/&#91;/g, "[")
    .replace(/&#93;/g, "]")
    .replace(/&amp;/g, "&");
}

/**
 * Serializes a list of OneBot v11 segments into a CQ-encoded string.
 */
export function stringifyCqCode(segments: readonly OneBotSegment[]): string {
  let out = "";
  for (const seg of segments) {
    if (seg.type === "text") {
      const rawText = seg.data.text;
      const text = rawText === undefined ? "" : String(rawText);
      if (text.length > 0) {
        out += escapeCqText(text);
      }
      continue;
    }
    const parts: string[] = [];
    for (const [key, value] of Object.entries(seg.data)) {
      if (value === undefined) continue;
      parts.push(`${key}=${escapeCqParam(String(value))}`);
    }
    out += parts.length > 0 ? `[CQ:${seg.type},${parts.join(",")}]` : `[CQ:${seg.type}]`;
  }
  return out;
}

/**
 * Parses a CQ-encoded string into an array of OneBot v11 segments.
 * Invalid/unclosed CQ tokens are preserved verbatim as unescaped text.
 */
export function parseCqCode(input: string): OneBotSegment[] {
  const segments: OneBotSegment[] = [];
  const len = input.length;
  let pos = 0;
  let textStart = 0;

  const flushText = (end: number): void => {
    if (end <= textStart) return;
    const raw = input.slice(textStart, end);
    const decoded = unescapeCqText(raw);
    if (decoded.length > 0) {
      appendTextSegment(segments, decoded);
    }
  };

  while (pos < len) {
    const openIdx = input.indexOf("[CQ:", pos);
    if (openIdx === -1) {
      break;
    }
    const closeIdx = input.indexOf("]", openIdx + 4);
    if (closeIdx === -1) {
      break;
    }

    const inner = input.slice(openIdx + 4, closeIdx);
    const parsed = parseCqInner(inner);
    if (!parsed) {
      pos = openIdx + 4;
      continue;
    }

    flushText(openIdx);
    segments.push(parsed);
    pos = closeIdx + 1;
    textStart = pos;
  }

  flushText(len);
  return segments;
}

function parseCqInner(inner: string): OneBotSegment | undefined {
  if (inner.length === 0) return undefined;
  const firstComma = inner.indexOf(",");
  const type = firstComma === -1 ? inner : inner.slice(0, firstComma);
  if (!CQ_TYPE_RE.test(type)) {
    return undefined;
  }

  const data: Record<string, CqParamValue> = {};
  if (firstComma !== -1) {
    const rest = inner.slice(firstComma + 1);
    if (rest.length > 0) {
      const pairs = rest.split(",");
      for (const pair of pairs) {
        if (pair.length === 0) continue;
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) {
          return undefined;
        }
        const key = pair.slice(0, eqIdx).trim();
        if (!key) {
          return undefined;
        }
        const rawVal = pair.slice(eqIdx + 1);
        data[key] = unescapeCqParam(rawVal);
      }
    }
  }

  return { type, data };
}

function appendTextSegment(segments: OneBotSegment[], text: string): void {
  const last = segments[segments.length - 1];
  if (last && last.type === "text" && typeof last.data.text === "string") {
    last.data.text += text;
    return;
  }
  segments.push({ type: "text", data: { text } });
}
