/**
 * Pure renderer UI for `y7nt-anti-recall`.
 *
 * Security & performance guarantees:
 * - Zero Node.js imports (safe for browser/renderer bundle).
 * - Strictly XSS-proof: uses `textContent` and `createElement` ONLY (zero HTML string injection).
 * - Zero polling / zero `setInterval`.
 * - Non-intrusive subtle gray badge + searchable recall history modal (`Esc` to close).
 */

import type { RendererToolkitApi } from "@y7nt/sdk";
import {
  IPC_UI_CHANNELS,
  PLUGIN_ID,
  type AntiRecallStateSnapshot,
  type RecallQuery,
  type RecallRecord,
} from "./types";

const STYLE_ELEMENT_ID = "y7nt-anti-recall-style";
const PLUGIN_STYLE_ATTR = "data-y7nt-plugin";
const MODAL_ELEMENT_ID = "y7nt-anti-recall-modal";
const DEFAULT_BADGE_TEXT = "已撤回";

export interface AntiRecallRendererBridge {
  getState(): Promise<AntiRecallStateSnapshot>;
  getHistory(query?: RecallQuery): Promise<RecallRecord[]>;
  clearHistory(): Promise<number>;
  onRecalled(handler: (record: RecallRecord) => void): () => void;
  onStateChange(handler: (state: AntiRecallStateSnapshot) => void): () => void;
}

export interface RendererActivateOptions {
  signal?: AbortSignal;
}

export function createBridgeFromToolkit(
  toolkit: RendererToolkitApi,
): AntiRecallRendererBridge {
  const invokeFn = typeof toolkit.invoke === "function" ? toolkit.invoke.bind(toolkit) : toolkit.ipc?.invoke?.bind(toolkit.ipc);
  const onFn = typeof toolkit.on === "function" ? toolkit.on.bind(toolkit) : toolkit.ipc?.on?.bind(toolkit.ipc);

  return Object.freeze({
    getState: async () => {
      if (!invokeFn) throw new Error("IPC invoke unavailable");
      return (await invokeFn(IPC_UI_CHANNELS.getState)) as AntiRecallStateSnapshot;
    },
    getHistory: async (query?: RecallQuery) => {
      if (!invokeFn) throw new Error("IPC invoke unavailable");
      return (await invokeFn(IPC_UI_CHANNELS.getHistory, query)) as RecallRecord[];
    },
    clearHistory: async () => {
      if (!invokeFn) throw new Error("IPC invoke unavailable");
      return (await invokeFn(IPC_UI_CHANNELS.clearHistory)) as number;
    },
    onRecalled: (handler: (record: RecallRecord) => void): (() => void) => {
      if (!onFn) return () => {};
      return onFn(IPC_UI_CHANNELS.recalledEvent, (payload) => {
        if (payload && typeof payload === "object") {
          handler(payload as RecallRecord);
        }
      });
    },
    onStateChange: (handler: (state: AntiRecallStateSnapshot) => void): (() => void) => {
      if (!onFn) return () => {};
      return onFn(IPC_UI_CHANNELS.stateEvent, (payload) => {
        if (payload && typeof payload === "object") {
          handler(payload as AntiRecallStateSnapshot);
        }
      });
    },
  });
}

const SAFE_STYLES = `
.y7nt-ar-badge {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.4;
  color: #6e7781;
  background: rgba(110, 119, 129, 0.14);
  border: 1px solid rgba(110, 119, 129, 0.24);
  user-select: none;
  vertical-align: middle;
}
.y7nt-ar-backdrop {
  position: fixed;
  inset: 0;
  z-index: 99990;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.36);
}
.y7nt-ar-dialog {
  width: min(580px, calc(100vw - 32px));
  max-height: min(76vh, 640px);
  display: flex;
  flex-direction: column;
  background: var(--bg_bottom_standard, #ffffff);
  color: var(--text_primary, #1f2328);
  border-radius: 12px;
  border: 1px solid var(--border_standard, rgba(31, 35, 40, 0.12));
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.18);
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.y7nt-ar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border_standard, rgba(31, 35, 40, 0.08));
}
.y7nt-ar-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}
.y7nt-ar-title {
  font-size: 15px;
  font-weight: 600;
}
.y7nt-ar-count {
  font-size: 12px;
  color: var(--text_secondary, #6e7781);
}
.y7nt-ar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.y7nt-ar-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border_standard, rgba(31, 35, 40, 0.16));
  background: var(--fill_light_primary, #f6f8fa);
  color: var(--text_primary, #24292f);
  font-size: 12px;
  cursor: pointer;
}
.y7nt-ar-btn:hover {
  background: var(--bg_top_light, #eaeef2);
}
.y7nt-ar-search-wrap {
  padding: 10px 16px;
  border-bottom: 1px solid var(--border_standard, rgba(31, 35, 40, 0.08));
}
.y7nt-ar-search {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border_standard, rgba(31, 35, 40, 0.18));
  background: var(--fill_light_primary, transparent);
  color: var(--text_primary, inherit);
  font-size: 13px;
  outline: none;
}
.y7nt-ar-list {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.y7nt-ar-item {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border_standard, rgba(31, 35, 40, 0.1));
  background: var(--bg_top_light, #f8fafc);
}
.y7nt-ar-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--text_secondary, #57606a);
}
.y7nt-ar-preview {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text_primary, #1f2328);
  white-space: pre-wrap;
  word-break: break-word;
}
.y7nt-ar-empty {
  padding: 36px 12px;
  text-align: center;
  color: var(--text_secondary, #6e7781);
  font-size: 13px;
}
@media (prefers-color-scheme: dark) {
  .y7nt-ar-dialog {
    background: var(--bg_bottom_standard, #1b1d22);
    color: var(--text_primary, #e6e8ec);
    border-color: var(--border_standard, rgba(255, 255, 255, 0.14));
  }
  .y7nt-ar-btn {
    background: var(--fill_light_primary, rgba(255, 255, 255, 0.08));
    color: var(--text_primary, #e6e8ec);
    border-color: var(--border_standard, rgba(255, 255, 255, 0.16));
  }
  .y7nt-ar-btn:hover {
    background: var(--bg_top_light, rgba(255, 255, 255, 0.14));
  }
  .y7nt-ar-item {
    background: var(--bg_top_light, rgba(255, 255, 255, 0.04));
    border-color: var(--border_standard, rgba(255, 255, 255, 0.1));
  }
  .y7nt-ar-preview {
    color: var(--text_primary, #e6e8ec);
  }
}
`.trim();

function pad2(num: number): string {
  return String(num).padStart(2, "0");
}

export function formatTimestamp(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function filterRecallRecords(
  records: readonly RecallRecord[],
  query: string,
): RecallRecord[] {
  const term = query.trim().toLowerCase();
  if (!term) return [...records];
  return records.filter((rec) => {
    const haystack = [
      rec.originalPreview,
      rec.senderName,
      rec.senderUid,
      rec.peerUid,
      rec.operatorName,
      rec.operatorUid,
      rec.msgId,
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(term);
  });
}

function clearElementChildren(el: Element): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function ensureStyles(doc: Document): void {
  const existing = doc.getElementById(STYLE_ELEMENT_ID);
  if (existing) {
    existing.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
    return;
  }
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
  style.textContent = SAFE_STYLES;
  const target = doc.head ?? doc.documentElement;
  target?.appendChild(style);
}

/**
 * Builds a subtle, non-intrusive gray badge element using `textContent` only.
 */
export function createRecallBadge(
  doc: Document,
  badgeText: string = DEFAULT_BADGE_TEXT,
  recalledAtMs?: number,
): HTMLElement {
  const badge = doc.createElement("span");
  badge.className = "y7nt-ar-badge";
  const label = badgeText.trim() || DEFAULT_BADGE_TEXT;
  badge.textContent = label;
  if (recalledAtMs !== undefined) {
    const formatted = formatTimestamp(recalledAtMs);
    if (formatted) {
      badge.setAttribute("title", `${label} · ${formatted}`);
    }
  }
  return badge;
}

export interface RecallModalHandle {
  element: HTMLElement;
  updateRecords(records: readonly RecallRecord[]): void;
  close(): void;
}

export interface RecallModalOptions {
  records: readonly RecallRecord[];
  onClear?: () => void | Promise<void>;
  onClose?: () => void;
}

/**
 * Creates and mounts a searchable, XSS-proof recall history modal.
 * Pressing `Escape` or clicking the backdrop closes the modal and removes listeners.
 */
export function createRecallHistoryModal(
  doc: Document,
  options: RecallModalOptions,
): RecallModalHandle {
  ensureStyles(doc);

  const existing = doc.getElementById(MODAL_ELEMENT_ID);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  let currentRecords: RecallRecord[] = [...options.records];
  let closed = false;

  const backdrop = doc.createElement("div");
  backdrop.id = MODAL_ELEMENT_ID;
  backdrop.className = "y7nt-ar-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "撤回记录");

  const dialog = doc.createElement("div");
  dialog.className = "y7nt-ar-dialog";

  const header = doc.createElement("div");
  header.className = "y7nt-ar-header";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "y7nt-ar-title-wrap";

  const title = doc.createElement("span");
  title.className = "y7nt-ar-title";
  title.textContent = "撤回记录";

  const count = doc.createElement("span");
  count.className = "y7nt-ar-count";

  titleWrap.appendChild(title);
  titleWrap.appendChild(count);

  const actions = doc.createElement("div");
  actions.className = "y7nt-ar-actions";

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "y7nt-ar-btn";
  clearBtn.textContent = "清空记录";

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "y7nt-ar-btn";
  closeBtn.textContent = "关闭";

  actions.appendChild(clearBtn);
  actions.appendChild(closeBtn);
  header.appendChild(titleWrap);
  header.appendChild(actions);

  const searchWrap = doc.createElement("div");
  searchWrap.className = "y7nt-ar-search-wrap";

  const searchInput = doc.createElement("input");
  searchInput.type = "search";
  searchInput.className = "y7nt-ar-search";
  searchInput.setAttribute("placeholder", "搜索消息内容、发送者、会话...");
  searchWrap.appendChild(searchInput);

  const list = doc.createElement("div");
  list.className = "y7nt-ar-list";

  dialog.appendChild(header);
  dialog.appendChild(searchWrap);
  dialog.appendChild(list);
  backdrop.appendChild(dialog);

  const renderList = (): void => {
    clearElementChildren(list);
    const filtered = filterRecallRecords(currentRecords, searchInput.value);
    count.textContent = `${filtered.length} 条`;

    if (filtered.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "y7nt-ar-empty";
      empty.textContent = currentRecords.length === 0 ? "暂无撤回记录" : "未找到匹配的撤回记录";
      list.appendChild(empty);
      return;
    }

    for (const rec of filtered) {
      const item = doc.createElement("div");
      item.className = "y7nt-ar-item";

      const meta = doc.createElement("div");
      meta.className = "y7nt-ar-item-meta";

      const badge = createRecallBadge(doc, rec.badgeText, rec.recalledAtMs);
      meta.appendChild(badge);

      const sender = doc.createElement("span");
      sender.textContent = rec.senderName || rec.senderUid || "未知发送者";
      meta.appendChild(sender);

      if (rec.peerUid) {
        const peer = doc.createElement("span");
        peer.textContent = `会话: ${rec.peerUid}`;
        meta.appendChild(peer);
      }

      if (rec.operatorName && rec.operatorName !== rec.senderName) {
        const op = doc.createElement("span");
        op.textContent = `操作者: ${rec.operatorName}`;
        meta.appendChild(op);
      }

      const time = doc.createElement("span");
      time.textContent = formatTimestamp(rec.recalledAtMs);
      meta.appendChild(time);

      const preview = doc.createElement("div");
      preview.className = "y7nt-ar-preview";
      preview.textContent = rec.originalPreview;

      item.appendChild(meta);
      item.appendChild(preview);
      list.appendChild(item);
    }
  };

  const onSearchInput = (): void => {
    renderList();
  };

  const onKeyDown = (event: Event): void => {
    const key = (event as { key?: string }).key;
    if (key === "Escape") {
      close();
    }
  };

  const onBackdropClick = (event: Event): void => {
    if (event.target === backdrop) {
      close();
    }
  };

  const onClearClick = (): void => {
    if (options.onClear) {
      void options.onClear();
    }
  };

  const onCloseClick = (): void => {
    close();
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    searchInput.removeEventListener("input", onSearchInput);
    clearBtn.removeEventListener("click", onClearClick);
    closeBtn.removeEventListener("click", onCloseClick);
    backdrop.removeEventListener("click", onBackdropClick);
    doc.removeEventListener("keydown", onKeyDown);
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    options.onClose?.();
  };

  searchInput.addEventListener("input", onSearchInput);
  clearBtn.addEventListener("click", onClearClick);
  closeBtn.addEventListener("click", onCloseClick);
  backdrop.addEventListener("click", onBackdropClick);
  doc.addEventListener("keydown", onKeyDown);

  renderList();
  doc.body?.appendChild(backdrop);

  return {
    element: backdrop,
    updateRecords: (nextRecords: readonly RecallRecord[]) => {
      currentRecords = [...nextRecords];
      renderList();
    },
    close,
  };
}

let activeRendererCleanup: (() => void) | undefined;

export function activate(
  toolkit?: RendererToolkitApi,
  options: RendererActivateOptions = {},
): () => void {
  if (options.signal?.aborted) {
    return () => {};
  }
  if (activeRendererCleanup) {
    activeRendererCleanup();
    activeRendererCleanup = undefined;
  }
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  const win = window as unknown as {
    y7ntAntiRecall?: AntiRecallRendererBridge;
    __y7ntAntiRecallOpenHistory?: () => Promise<void>;
    /** Helper for host/view integrations to render inline recall badges cleanly. */
    __y7ntAntiRecallCreateBadge?: (badgeText?: string, recalledAtMs?: number) => HTMLElement;
  };

  ensureStyles(document);

  let disposed = false;
  let currentModal: RecallModalHandle | undefined;
  const cachedRecalls: RecallRecord[] = [];
  const disposers: Array<() => void> = [];

  const bridge = toolkit ? createBridgeFromToolkit(toolkit) : win.y7ntAntiRecall;
  if (bridge) {
    const offRecalled = bridge.onRecalled((record) => {
      if (disposed || options.signal?.aborted) return;
      const idx = cachedRecalls.findIndex((r) => r.msgId === record.msgId);
      if (idx >= 0) {
        cachedRecalls.splice(idx, 1);
      }
      cachedRecalls.unshift(record);
      if (currentModal) {
        currentModal.updateRecords(cachedRecalls);
      }
    });
    disposers.push(offRecalled);
  }

  const openHistory = async (): Promise<void> => {
    if (disposed || options.signal?.aborted) return;
    if (bridge) {
      try {
        const latest = await bridge.getHistory();
        if (disposed || options.signal?.aborted) return;
        cachedRecalls.length = 0;
        cachedRecalls.push(...latest);
      } catch {
        // Fallback to local session list if IPC unavailable
      }
    }
    if (disposed || options.signal?.aborted) return;

    currentModal = createRecallHistoryModal(document, {
      records: cachedRecalls,
      onClear: async () => {
        if (disposed || options.signal?.aborted) return;
        if (bridge) {
          await bridge.clearHistory();
        }
        if (disposed || options.signal?.aborted) return;
        cachedRecalls.length = 0;
        currentModal?.updateRecords(cachedRecalls);
      },
      onClose: () => {
        currentModal = undefined;
      },
    });
  };

  const createInlineBadge = (badgeText?: string, recalledAtMs?: number): HTMLElement => {
    ensureStyles(document);
    return createRecallBadge(document, badgeText, recalledAtMs);
  };

  win.__y7ntAntiRecallOpenHistory = openHistory;
  win.__y7ntAntiRecallCreateBadge = createInlineBadge;

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    currentModal?.close();
    currentModal = undefined;
    for (let i = disposers.length - 1; i >= 0; i--) {
      disposers[i]?.();
    }
    disposers.length = 0;
    if (win.__y7ntAntiRecallOpenHistory === openHistory) {
      delete win.__y7ntAntiRecallOpenHistory;
    }
    if (win.__y7ntAntiRecallCreateBadge === createInlineBadge) {
      delete win.__y7ntAntiRecallCreateBadge;
    }
    const styleEl = document.getElementById(STYLE_ELEMENT_ID);
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    if (typeof document.querySelectorAll === "function") {
      const tagged = document.querySelectorAll(`style[${PLUGIN_STYLE_ATTR}="${PLUGIN_ID}"]`);
      for (let i = 0; i < tagged.length; i++) {
        const node = tagged[i];
        if (node && node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
    }
    if (activeRendererCleanup === cleanup) {
      activeRendererCleanup = undefined;
    }
  };

  if (options.signal) {
    const onAbort = (): void => cleanup();
    options.signal.addEventListener("abort", onAbort, { once: true });
    disposers.push(() => options.signal?.removeEventListener("abort", onAbort));
  }

  activeRendererCleanup = cleanup;
  return cleanup;
}

export function deactivate(): void {
  activeRendererCleanup?.();
}

export const activateRenderer = activate;
export const deactivateRenderer = deactivate;

export default {
  activate,
  deactivate,
};
