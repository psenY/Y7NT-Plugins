/**
 * Zero-dependency, XSS-proof Markdown AST/token parser and safe DOM renderer.
 *
 * Security invariants:
 * - Zero `innerHTML` / raw HTML injection anywhere.
 * - DOM nodes are built strictly via `createElement` + `textContent`.
 * - Links strictly enforce `http:` / `https:` allowlist (`validateExternalUrl`)
 *   with `rel="noopener noreferrer"`. Unsafe schemes stay literal plain text.
 * - `serializeMarkdownToSafeHtml` escapes every text node and attribute.
 * - `MutationObserver` attaches ONLY to the message container when enabled.
 */

import type { EffectDisposer } from "@y7nt/sdk";
import { validateExternalUrl } from "./direct-link";

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; href: string; children: InlineNode[] };

export type BlockNode =
  | { type: "heading"; depth: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "code_block"; lang: string; code: string }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "paragraph"; children: InlineNode[] };

const MAX_INLINE_DEPTH = 6;
const MAX_BLOCK_DEPTH = 6;

export const MARKDOWN_RENDERED_ATTR = "data-y7nt-md-rendered";
export const MARKDOWN_STYLE_ID = "y7nt-essentials-markdown-css";

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

function pushText(out: InlineNode[], value: string): void {
  if (value.length === 0) {
    return;
  }
  const prev = out[out.length - 1];
  if (prev && prev.type === "text") {
    prev.value += value;
  } else {
    out.push({ type: "text", value });
  }
}

function findClosingDelimiter(input: string, start: number, marker: string): number {
  let idx = start;
  while (idx < input.length) {
    if (input[idx] === "\\") {
      idx += 2;
      continue;
    }
    if (input.startsWith(marker, idx)) {
      return idx;
    }
    idx++;
  }
  return -1;
}

function findClosingParen(input: string, start: number): number {
  let depth = 0;
  let idx = start;
  while (idx < input.length) {
    const ch = input[idx];
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth === 0) {
        return idx;
      }
      depth--;
    }
    idx++;
  }
  return -1;
}

export function parseInlineMarkdown(input: string, depth: number = 0): InlineNode[] {
  const nodes: InlineNode[] = [];
  if (input.length === 0) {
    return nodes;
  }
  if (depth >= MAX_INLINE_DEPTH) {
    return [{ type: "text", value: input }];
  }

  let i = 0;
  while (i < input.length) {
    const ch = input[i];

    // Backslash escape for punctuation
    if (ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1];
      if (next && "\\`*_{}[]()#+-.!~".includes(next)) {
        pushText(nodes, next);
        i += 2;
        continue;
      }
    }

    // Inline code span: `code` (or multi-backtick ``a`b``)
    if (ch === "`") {
      let tickCount = 1;
      while (input[i + tickCount] === "`") {
        tickCount++;
      }
      const fence = "`".repeat(tickCount);
      const closeIdx = input.indexOf(fence, i + tickCount);
      if (closeIdx !== -1) {
        const rawCode = input.slice(i + tickCount, closeIdx);
        nodes.push({ type: "code", value: rawCode });
        i = closeIdx + tickCount;
        continue;
      }
      pushText(nodes, fence);
      i += tickCount;
      continue;
    }

    // Link: [label](url) — strictly allow http: / https:
    if (ch === "[") {
      const labelEnd = input.indexOf("]", i + 1);
      if (labelEnd !== -1 && input[labelEnd + 1] === "(") {
        const urlEnd = findClosingParen(input, labelEnd + 2);
        if (urlEnd !== -1) {
          const rawLabel = input.slice(i + 1, labelEnd);
          const rawHref = input.slice(labelEnd + 2, urlEnd).trim();
          const checked = validateExternalUrl(rawHref);
          if (checked.ok) {
            nodes.push({
              type: "link",
              href: checked.url,
              children: parseInlineMarkdown(rawLabel, depth + 1),
            });
          } else {
            // Keep unsafe schemes as plain escaped text, never as an anchor.
            pushText(nodes, input.slice(i, urlEnd + 1));
          }
          i = urlEnd + 1;
          continue;
        }
      }
    }

    // Strikethrough: ~~text~~
    if (input.startsWith("~~", i)) {
      const closeIdx = findClosingDelimiter(input, i + 2, "~~");
      if (closeIdx > i + 2) {
        nodes.push({
          type: "strike",
          children: parseInlineMarkdown(input.slice(i + 2, closeIdx), depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Bold: **text** or __text__
    if (input.startsWith("**", i) || input.startsWith("__", i)) {
      const marker = input.slice(i, i + 2);
      const closeIdx = findClosingDelimiter(input, i + 2, marker);
      if (closeIdx > i + 2) {
        nodes.push({
          type: "bold",
          children: parseInlineMarkdown(input.slice(i + 2, closeIdx), depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic: *text* or _text_ (avoid matching intraword underscores like foo_bar_baz)
    if (ch === "*" || ch === "_") {
      const prev = i > 0 ? input[i - 1] : undefined;
      const next = input[i + 1];
      const intrawordUnderscore =
        ch === "_" &&
        prev !== undefined &&
        /[a-zA-Z0-9]/.test(prev);
      if (!intrawordUnderscore && next !== undefined && next !== " " && next !== ch) {
        const closeIdx = findClosingDelimiter(input, i + 1, ch);
        if (closeIdx > i + 1) {
          const inner = input.slice(i + 1, closeIdx);
          if (!inner.endsWith(" ")) {
            nodes.push({
              type: "italic",
              children: parseInlineMarkdown(inner, depth + 1),
            });
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }

    pushText(nodes, ch ?? "");
    i++;
  }

  return nodes;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_OPEN_RE = /^(`{3,}|~{3,})([a-zA-Z0-9_+-]*)\s*$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s*\d+[.)]\s+(.*)$/;

function isBlockStart(line: string): boolean {
  return (
    FENCE_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_ITEM_RE.test(line) ||
    ORDERED_ITEM_RE.test(line)
  );
}

export function parseMarkdown(source: string, depth: number = 0): BlockNode[] {
  const blocks: BlockNode[] = [];
  if (typeof source !== "string" || source.length === 0) {
    return blocks;
  }

  const lines = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Skip blank lines
    if (line.trim().length === 0) {
      i++;
      continue;
    }

    // Fenced code block: ```lang ... ``` or ~~~lang ... ~~~
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1] ?? "```";
      const fenceChar = fenceMarker[0] ?? "`";
      const lang = (fenceMatch[2] ?? "").slice(0, 32);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const trimmed = current.trim();
        if (
          trimmed.length >= fenceMarker.length &&
          trimmed.split("").every((c) => c === fenceChar)
        ) {
          i++;
          break;
        }
        codeLines.push(current);
        i++;
      }
      blocks.push({ type: "code_block", lang, code: codeLines.join("\n") });
      continue;
    }

    // Heading: # .. ######
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      const rawDepth = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      const content = headingMatch[2] ?? "";
      blocks.push({ type: "heading", depth: rawDepth, children: parseInlineMarkdown(content) });
      i++;
      continue;
    }

    // Blockquote: > ...
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const match = BLOCKQUOTE_RE.exec(current);
        if (!match) {
          break;
        }
        quoteLines.push(match[1] ?? "");
        i++;
      }
      const quoteText = quoteLines.join("\n");
      const innerBlocks =
        depth < MAX_BLOCK_DEPTH
          ? parseMarkdown(quoteText, depth + 1)
          : [{ type: "paragraph" as const, children: parseInlineMarkdown(quoteText) }];
      blocks.push({ type: "blockquote", blocks: innerBlocks });
      continue;
    }

    // Unordered list
    if (UNORDERED_ITEM_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const match = UNORDERED_ITEM_RE.exec(lines[i] ?? "");
        if (!match) {
          break;
        }
        items.push(parseInlineMarkdown(match[1] ?? ""));
        i++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (ORDERED_ITEM_RE.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const match = ORDERED_ITEM_RE.exec(lines[i] ?? "");
        if (!match) {
          break;
        }
        items.push(parseInlineMarkdown(match[1] ?? ""));
        i++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph (collect consecutive non-empty non-block-start lines)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      if (next.trim().length === 0 || isBlockStart(next)) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ type: "paragraph", children: parseInlineMarkdown(paraLines.join("\n")) });
  }

  return blocks;
}

function serializeInlineToSafeHtml(nodes: readonly InlineNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        parts.push(escapeHtml(node.value));
        break;
      case "code":
        parts.push(`<code>${escapeHtml(node.value)}</code>`);
        break;
      case "bold":
        parts.push(`<strong>${serializeInlineToSafeHtml(node.children)}</strong>`);
        break;
      case "italic":
        parts.push(`<em>${serializeInlineToSafeHtml(node.children)}</em>`);
        break;
      case "strike":
        parts.push(`<del>${serializeInlineToSafeHtml(node.children)}</del>`);
        break;
      case "link": {
        const checked = validateExternalUrl(node.href);
        if (!checked.ok) {
          parts.push(serializeInlineToSafeHtml(node.children));
        } else {
          parts.push(
            `<a href="${escapeHtml(checked.url)}" target="_blank" rel="noopener noreferrer">${serializeInlineToSafeHtml(node.children)}</a>`,
          );
        }
        break;
      }
    }
  }
  return parts.join("");
}

/**
 * Serializes Markdown AST to strictly escaped HTML for testing/inspection.
 * (DOM rendering uses `renderMarkdownToFragment` with `createElement`/`textContent`.)
 */
export function renderMarkdownToSafeHtml(source: string): string {
  const blocks = parseMarkdown(source);
  return serializeBlocksToSafeHtml(blocks);
}

function serializeBlocksToSafeHtml(blocks: readonly BlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        parts.push(
          `<h${block.depth}>${serializeInlineToSafeHtml(block.children)}</h${block.depth}>`,
        );
        break;
      case "code_block": {
        const langAttr = block.lang ? ` class="language-${escapeHtml(block.lang)}"` : "";
        parts.push(
          `<pre data-y7nt-code="1"><button type="button" class="y7nt-md-copy-btn">复制</button><code${langAttr}>${escapeHtml(block.code)}</code></pre>`,
        );
        break;
      }
      case "blockquote":
        parts.push(`<blockquote>${serializeBlocksToSafeHtml(block.blocks)}</blockquote>`);
        break;
      case "list": {
        const tag = block.ordered ? "ol" : "ul";
        const itemsHtml = block.items
          .map((item) => `<li>${serializeInlineToSafeHtml(item)}</li>`)
          .join("");
        parts.push(`<${tag}>${itemsHtml}</${tag}>`);
        break;
      }
      case "paragraph":
        parts.push(`<p>${serializeInlineToSafeHtml(block.children)}</p>`);
        break;
    }
  }
  return parts.join("");
}

export function buildMarkdownCss(): string {
  return [
    ".y7nt-md-block { line-height: 1.5; word-break: break-word; }",
    ".y7nt-md-block h1, .y7nt-md-block h2, .y7nt-md-block h3,",
    ".y7nt-md-block h4, .y7nt-md-block h5, .y7nt-md-block h6 { margin: 0.4em 0 0.25em; font-weight: 600; }",
    ".y7nt-md-block p { margin: 0.25em 0; }",
    ".y7nt-md-block code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; padding: 0.1em 0.35em; border-radius: 4px; background: rgba(127,127,127,0.16); }",
    ".y7nt-md-code-wrap { position: relative; margin: 0.4em 0; border-radius: 6px; padding: 0.6em 0.75em; background: rgba(127,127,127,0.12); overflow-x: auto; }",
    ".y7nt-md-code-wrap pre { margin: 0; white-space: pre; }",
    ".y7nt-md-code-wrap code { padding: 0; background: transparent; }",
    ".y7nt-md-copy-btn { position: absolute; top: 6px; right: 6px; font-size: 11px; padding: 2px 8px; border: 1px solid rgba(127,127,127,0.35); border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }",
    ".y7nt-md-block blockquote { margin: 0.35em 0; padding-left: 0.75em; border-left: 3px solid rgba(127,127,127,0.45); opacity: 0.9; }",
    ".y7nt-md-block ul, .y7nt-md-block ol { margin: 0.25em 0; padding-left: 1.4em; }",
    ".y7nt-md-block a { text-decoration: underline; }",
  ].join("\n");
}

function appendInlineNodes(
  doc: Document,
  parent: Node,
  nodes: readonly InlineNode[],
): void {
  for (const node of nodes) {
    switch (node.type) {
      case "text": {
        parent.appendChild(doc.createTextNode(node.value));
        break;
      }
      case "code": {
        const el = doc.createElement("code");
        el.textContent = node.value;
        parent.appendChild(el);
        break;
      }
      case "bold": {
        const el = doc.createElement("strong");
        appendInlineNodes(doc, el, node.children);
        parent.appendChild(el);
        break;
      }
      case "italic": {
        const el = doc.createElement("em");
        appendInlineNodes(doc, el, node.children);
        parent.appendChild(el);
        break;
      }
      case "strike": {
        const el = doc.createElement("del");
        appendInlineNodes(doc, el, node.children);
        parent.appendChild(el);
        break;
      }
      case "link": {
        const checked = validateExternalUrl(node.href);
        if (!checked.ok) {
          appendInlineNodes(doc, parent, node.children);
          break;
        }
        const anchor = doc.createElement("a");
        anchor.setAttribute("href", checked.url);
        anchor.setAttribute("target", "_blank");
        anchor.setAttribute("rel", "noopener noreferrer");
        appendInlineNodes(doc, anchor, node.children);
        parent.appendChild(anchor);
        break;
      }
    }
  }
}

export interface RenderMarkdownOptions {
  copyText?: (text: string) => Promise<void> | void;
  pendingTimers?: Set<ReturnType<typeof setTimeout>>;
}

function appendBlockNodes(
  doc: Document,
  parent: Node,
  blocks: readonly BlockNode[],
  options: RenderMarkdownOptions,
): void {
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const el = doc.createElement(`h${block.depth}`);
        appendInlineNodes(doc, el, block.children);
        parent.appendChild(el);
        break;
      }
      case "code_block": {
        const wrap = doc.createElement("div");
        wrap.setAttribute("class", "y7nt-md-code-wrap");

        const btn = doc.createElement("button");
        btn.setAttribute("type", "button");
        btn.setAttribute("class", "y7nt-md-copy-btn");
        btn.setAttribute("aria-label", "复制代码");
        btn.textContent = "复制";
        const codeText = block.code;
        btn.addEventListener("click", () => {
          const run = options.copyText
            ? Promise.resolve(options.copyText(codeText))
            : typeof navigator !== "undefined" && navigator.clipboard
              ? navigator.clipboard.writeText(codeText)
              : Promise.resolve();
          run
            .then(() => {
              btn.textContent = "已复制";
              const timer = setTimeout(() => {
                options.pendingTimers?.delete(timer);
                btn.textContent = "复制";
              }, 1200);
              options.pendingTimers?.add(timer);
              if (typeof timer === "object" && timer !== null && "unref" in timer) {
                (timer as { unref?: () => void }).unref?.();
              }
            })
            .catch(() => {
              btn.textContent = "复制失败";
            });
        });

        const pre = doc.createElement("pre");
        const codeEl = doc.createElement("code");
        if (block.lang) {
          codeEl.setAttribute("class", `language-${block.lang}`);
        }
        codeEl.textContent = codeText;
        pre.appendChild(codeEl);

        wrap.appendChild(btn);
        wrap.appendChild(pre);
        parent.appendChild(wrap);
        break;
      }
      case "blockquote": {
        const el = doc.createElement("blockquote");
        appendBlockNodes(doc, el, block.blocks, options);
        parent.appendChild(el);
        break;
      }
      case "list": {
        const el = doc.createElement(block.ordered ? "ol" : "ul");
        for (const item of block.items) {
          const li = doc.createElement("li");
          appendInlineNodes(doc, li, item);
          el.appendChild(li);
        }
        parent.appendChild(el);
        break;
      }
      case "paragraph": {
        const el = doc.createElement("p");
        appendInlineNodes(doc, el, block.children);
        parent.appendChild(el);
        break;
      }
    }
  }
}

/**
 * Builds safe DOM nodes from Markdown source using only `createElement` and `textContent`.
 */
export function renderMarkdownToElement(
  doc: Document,
  source: string,
  options: RenderMarkdownOptions = {},
): HTMLElement {
  const wrapper = doc.createElement("div");
  wrapper.setAttribute("class", "y7nt-md-block");
  const blocks = parseMarkdown(source);
  appendBlockNodes(doc, wrapper, blocks, options);
  return wrapper;
}

const MARKDOWN_HINT_RE = /(^|\n)(#{1,6}\s|```|~~~|>\s|[-*+]\s|\d+[.)]\s)|(\*\*|__|~~|`[^`]+`|\[[^\]]+\]\([^)]+\))/;

export function looksLikeMarkdown(text: string): boolean {
  return text.length > 0 && MARKDOWN_HINT_RE.test(text);
}

export interface AttachMarkdownObserverDeps {
  enabled: boolean;
  document: Document;
  messageContainer: Element | null | undefined;
  messageSelector?: string;
  copyText?: (text: string) => Promise<void> | void;
  MutationObserverCtor?: typeof MutationObserver;
}

const DEFAULT_MESSAGE_SELECTOR = ".message-content .text-normal, [data-y7nt-md-source]";

function clearElementChildren(el: Element): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Attaches a `MutationObserver` ONLY to the provided `messageContainer`
 * when `enabled === true`. Disabled mode installs 0 styles and 0 observers.
 */
export function attachMarkdownObserver(
  deps: AttachMarkdownObserverDeps,
): EffectDisposer {
  if (!deps.enabled || !deps.messageContainer) {
    return () => {};
  }

  const doc = deps.document;
  const container = deps.messageContainer;
  const selector = deps.messageSelector ?? DEFAULT_MESSAGE_SELECTOR;
  const ObserverCtor =
    deps.MutationObserverCtor ??
    (typeof MutationObserver === "function" ? MutationObserver : undefined);

  let styleEl: Element | null = null;
  const existingStyle = doc.getElementById(MARKDOWN_STYLE_ID);
  if (existingStyle) {
    existingStyle.setAttribute("data-y7nt-plugin", "y7nt-essentials");
  } else if (doc.head) {
    styleEl = doc.createElement("style");
    styleEl.setAttribute("id", MARKDOWN_STYLE_ID);
    styleEl.setAttribute("data-y7nt-plugin", "y7nt-essentials");
    styleEl.textContent = buildMarkdownCss();
    doc.head.appendChild(styleEl);
  }

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  const renderOptions: RenderMarkdownOptions = { copyText: deps.copyText, pendingTimers };
  const processElement = (el: Element): void => {
    if (el.getAttribute(MARKDOWN_RENDERED_ATTR) === "1") {
      return;
    }
    const raw = el.textContent ?? "";
    if (!looksLikeMarkdown(raw)) {
      return;
    }
    const rendered = renderMarkdownToElement(doc, raw, renderOptions);
    el.setAttribute(MARKDOWN_RENDERED_ATTR, "1");
    clearElementChildren(el);
    el.appendChild(rendered);
  };

  const scanContainer = (): void => {
    const targets = container.querySelectorAll(selector);
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (target) {
        processElement(target);
      }
    }
  };

  scanContainer();

  let observer: MutationObserver | undefined;
  if (ObserverCtor) {
    observer = new ObserverCtor((mutations) => {
      for (const mutation of mutations) {
        const added = mutation.addedNodes;
        for (let i = 0; i < added.length; i++) {
          const node = added[i];
          if (!node || node.nodeType !== 1) {
            continue;
          }
          const el = node as Element;
          if (typeof el.matches === "function" && el.matches(selector)) {
            processElement(el);
          }
          if (typeof el.querySelectorAll === "function") {
            const nested = el.querySelectorAll(selector);
            for (let j = 0; j < nested.length; j++) {
              const child = nested[j];
              if (child) {
                processElement(child);
              }
            }
          }
        }
      }
    });
    observer.observe(container, { childList: true, subtree: true });
  }

  return () => {
    observer?.disconnect();
    observer = undefined;
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    styleEl = null;
  };
}
