import type { RendererToolkitApi } from "@y7nt/sdk";
import {
  DEFAULT_DEVTOOLS_CONFIG,
  DEVTOOLS_IPC_CHANNELS,
  PLUGIN_ID,
  type CapturedIpcEntry,
  type DevtoolsActionResult,
  type DevtoolsBridge,
  type DevtoolsConfig,
  type DevtoolsState,
  type DiagnosticExportResult,
  type PerfWaterfallSnapshot,
  type SnifferDirectionFilter,
  type SnifferFilterInput,
  type SnifferStatus,
} from "./types";

const UI_STYLE_ID = "y7nt-devtools:ui";
const UI_DATA_ATTR = "data-y7nt-devtools-ui";
const PLUGIN_STYLE_ATTR = "data-y7nt-plugin";

export interface RendererActivateOptions {
  signal?: AbortSignal;
}

export function createBridgeFromToolkit(toolkit: RendererToolkitApi): DevtoolsBridge {
  const invokeFn =
    typeof toolkit.invoke === "function"
      ? toolkit.invoke.bind(toolkit)
      : toolkit.ipc?.invoke?.bind(toolkit.ipc);
  const call = <T>(channel: string, ...args: unknown[]): Promise<T> => {
    if (!invokeFn) {
      return Promise.reject(new Error("IPC invoke unavailable"));
    }
    return invokeFn(channel, ...args) as Promise<T>;
  };

  return Object.freeze({
    openPanel: () => call<DevtoolsActionResult<DevtoolsState>>(DEVTOOLS_IPC_CHANNELS.openPanel),
    closePanel: () => call<DevtoolsActionResult<DevtoolsState>>(DEVTOOLS_IPC_CHANNELS.closePanel),
    getState: () => call<DevtoolsState>(DEVTOOLS_IPC_CHANNELS.getState),
    startCapture: (filter: SnifferFilterInput) =>
      call<DevtoolsActionResult<SnifferStatus>>(DEVTOOLS_IPC_CHANNELS.startCapture, filter),
    stopCapture: () => call<DevtoolsActionResult<SnifferStatus>>(DEVTOOLS_IPC_CHANNELS.stopCapture),
    clearEntries: () => call<DevtoolsActionResult<SnifferStatus>>(DEVTOOLS_IPC_CHANNELS.clearEntries),
    async getEntries(limit?: number, query?: string): Promise<CapturedIpcEntry[]> {
      const result = await call<unknown>(DEVTOOLS_IPC_CHANNELS.getEntries, limit, query);
      return Array.isArray(result) ? (result as CapturedIpcEntry[]) : [];
    },
    getPerfSnapshot: (sampleEventLoopMs?: number) =>
      call<PerfWaterfallSnapshot>(DEVTOOLS_IPC_CHANNELS.getPerfSnapshot, sampleEventLoopMs),
    exportDiagnostics: (persistToDisk = false) =>
      call<DiagnosticExportResult>(DEVTOOLS_IPC_CHANNELS.exportDiagnostics, persistToDisk),
    updateConfig: (partial: Partial<DevtoolsConfig>) =>
      call<DevtoolsActionResult<DevtoolsConfig>>(DEVTOOLS_IPC_CHANNELS.updateConfig, partial),
  });
}

function ensureUiStyles(doc: Document): void {
  const head = doc.head ?? doc.documentElement;
  if (!head) return;
  const existing = head.querySelector(`style[${UI_DATA_ATTR}="${UI_STYLE_ID}"]`);
  if (existing) {
    existing.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
    return;
  }
  const styleEl = doc.createElement("style");
  styleEl.setAttribute(UI_DATA_ATTR, UI_STYLE_ID);
  styleEl.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
  styleEl.textContent = [
    ".y7dt-root {",
    "  display: flex;",
    "  flex-direction: column;",
    "  gap: 12px;",
    "  padding: 16px;",
    "  color: var(--text_primary, #e6e8ec);",
    "  background: var(--bg_bottom_standard, #1b1d22);",
    "  border-radius: 12px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.12));",
    "  font-family: inherit;",
    "  font-size: 12px;",
    "}",
    ".y7dt-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }",
    ".y7dt-title { margin: 0; font-size: 16px; font-weight: 600; }",
    ".y7dt-subtitle { margin: 2px 0 0; font-size: 11px; color: var(--text_secondary, #9aa0a6); }",
    ".y7dt-badge {",
    "  display: inline-block;",
    "  padding: 2px 8px;",
    "  border-radius: 999px;",
    "  font-size: 11px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.16));",
    "  color: var(--text_secondary, #9aa0a6);",
    "}",
    ".y7dt-badge-active { color: #16a34a; border-color: #16a34a; }",
    ".y7dt-card {",
    "  display: flex;",
    "  flex-direction: column;",
    "  gap: 8px;",
    "  padding: 12px;",
    "  border-radius: 10px;",
    "  background: var(--bg_top_light, rgba(255,255,255,0.04));",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.08));",
    "}",
    ".y7dt-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }",
    ".y7dt-input, .y7dt-select {",
    "  box-sizing: border-box;",
    "  padding: 5px 8px;",
    "  border-radius: 6px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.16));",
    "  background: var(--fill_light_primary, rgba(0,0,0,0.22));",
    "  color: var(--text_primary, #e6e8ec);",
    "  font-size: 12px;",
    "}",
    ".y7dt-input-grow { flex: 1; min-width: 200px; }",
    ".y7dt-btn {",
    "  padding: 5px 10px;",
    "  border-radius: 6px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.16));",
    "  background: var(--fill_light_primary, rgba(255,255,255,0.06));",
    "  color: var(--text_primary, #e6e8ec);",
    "  font-size: 12px;",
    "  cursor: pointer;",
    "}",
    ".y7dt-btn-primary { background: var(--brand_standard, #0099ff); border-color: transparent; color: #ffffff; }",
    ".y7dt-btn-danger { color: var(--feedback_error, #ff5f56); border-color: var(--feedback_error, #ff5f56); }",
    ".y7dt-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }",
    ".y7dt-stat { padding: 8px; border-radius: 8px; background: var(--fill_light_primary, rgba(0,0,0,0.18)); }",
    ".y7dt-stat-label { font-size: 11px; color: var(--text_secondary, #9aa0a6); }",
    ".y7dt-stat-value { font-size: 15px; font-weight: 600; margin-top: 2px; }",
    ".y7dt-list { display: flex; flex-direction: column; gap: 4px; max-height: 260px; overflow: auto; }",
    ".y7dt-item {",
    "  padding: 6px 8px;",
    "  border-radius: 6px;",
    "  background: var(--fill_light_primary, rgba(0,0,0,0.18));",
    "  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;",
    "  font-size: 11px;",
    "  white-space: pre-wrap;",
    "  word-break: break-all;",
    "}",
    ".y7dt-table { width: 100%; border-collapse: collapse; font-size: 11px; }",
    ".y7dt-table th, .y7dt-table td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--border_standard, rgba(255,255,255,0.08)); }",
    ".y7dt-status { font-size: 12px; color: var(--text_secondary, #9aa0a6); min-height: 16px; }",
    ".y7dt-status-err { color: var(--feedback_error, #ff5f56); }",
    "@media (prefers-color-scheme: light) {",
    "  .y7dt-root { color: #1f2329; background: #ffffff; border-color: rgba(0,0,0,0.12); }",
    "  .y7dt-card { background: #f5f6f8; border-color: rgba(0,0,0,0.08); }",
    "  .y7dt-stat, .y7dt-item { background: #eceef2; }",
    "  .y7dt-input, .y7dt-select, .y7dt-btn { color: #1f2329; background: #ffffff; border-color: rgba(0,0,0,0.18); }",
    "}",
  ].join("\n");
  head.appendChild(styleEl);
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function parseFilterInput(raw: string, direction: SnifferDirectionFilter): SnifferFilterInput {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { direction, allowAll: false };
  }
  const tokens = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const channels: string[] = [];
  const channelPrefixes: string[] = [];
  const cmdNames: string[] = [];

  for (const token of tokens) {
    if (token.startsWith("cmd:")) {
      const cmd = token.slice(4).trim();
      if (cmd.length > 0) cmdNames.push(cmd);
    } else if (token.startsWith("prefix:")) {
      const pref = token.slice(7).trim();
      if (pref.length > 0) channelPrefixes.push(pref);
    } else if (token.includes("/")) {
      channels.push(token);
    } else {
      channelPrefixes.push(token);
    }
  }

  return {
    channels,
    channelPrefixes,
    cmdNames,
    direction,
    allowAll: false,
  };
}

function formatEntryLine(entry: CapturedIpcEntry): string {
  const ts = new Date(entry.timestamp).toISOString().slice(11, 23);
  const cmdPart = entry.cmdName ? ` [${entry.cmdName}]` : "";
  const preview = (() => {
    try {
      return JSON.stringify(entry.argsPreview);
    } catch {
      return "[unserializable]";
    }
  })();
  return `#${entry.id} ${ts} ${entry.direction.toUpperCase()} ${entry.channel}${cmdPart} (${entry.byteEstimate} B) ${preview}`;
}

export interface DevtoolsUIHandle {
  refresh(): Promise<void>;
  refreshPerf(): Promise<void>;
  clearFilter(): void;
  dispose(): void;
}

/**
 * Mounts the Y7NT DevTools studio UI using `createElement` + `textContent` only.
 * Zero polling, safe DOM creation only, manual refresh buttons, `Esc` clears filter.
 */
export function mountDevtoolsUI(
  container: HTMLElement,
  bridge: DevtoolsBridge,
  doc: Document = container.ownerDocument,
): DevtoolsUIHandle {
  ensureUiStyles(doc);

  let disposed = false;
  const listeners: Array<() => void> = [];
  const bind = (target: EventTarget, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    listeners.push(() => target.removeEventListener(type, handler));
  };

  const root = el(doc, "div", "y7dt-root");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Y7NT DevTools 调试与性能面板");

  const header = el(doc, "div", "y7dt-header");
  const titleBox = el(doc, "div");
  titleBox.appendChild(el(doc, "h2", "y7dt-title", "Y7NT DevTools 调试与性能面板"));
  titleBox.appendChild(
    el(doc, "p", "y7dt-subtitle", "Tier 0 安全模式 · 按需作用域监听 · 零后台轮询 · Esc 清空过滤词"),
  );
  header.appendChild(titleBox);

  const badgeEl = el(doc, "span", "y7dt-badge", "已停止 · 0 监听");
  header.appendChild(badgeEl);
  root.appendChild(header);

  const statusEl = el(doc, "div", "y7dt-status", "");
  const setStatus = (msg: string, isError = false) => {
    statusEl.textContent = msg;
    statusEl.className = isError ? "y7dt-status y7dt-status-err" : "y7dt-status";
  };

  // IPC Sniffer card
  const ipcCard = el(doc, "div", "y7dt-card");
  ipcCard.appendChild(el(doc, "strong", "", "按需作用域 IPC 嗅探器"));

  const controlsRow = el(doc, "div", "y7dt-row");
  const filterInput = el(doc, "input", "y7dt-input y7dt-input-grow");
  filterInput.type = "text";
  filterInput.placeholder = "精确通道 / 前缀 / cmd:命令名（逗号分隔，按 Esc 清空）";
  filterInput.value = DEFAULT_DEVTOOLS_CONFIG.defaultChannelFilter;

  const directionSelect = el(doc, "select", "y7dt-select");
  for (const [value, label] of [
    ["both", "双向"],
    ["down", "下行 (down)"],
    ["up", "上行 (up)"],
  ] as const) {
    const opt = el(doc, "option", "", label);
    opt.value = value;
    directionSelect.appendChild(opt);
  }

  const startBtn = el(doc, "button", "y7dt-btn y7dt-btn-primary", "开始监听");
  startBtn.type = "button";
  const stopBtn = el(doc, "button", "y7dt-btn y7dt-btn-danger", "停止监听");
  stopBtn.type = "button";
  const clearBtn = el(doc, "button", "y7dt-btn", "清空缓冲");
  clearBtn.type = "button";
  const refreshBtn = el(doc, "button", "y7dt-btn", "手动刷新");
  refreshBtn.type = "button";

  controlsRow.appendChild(filterInput);
  controlsRow.appendChild(directionSelect);
  controlsRow.appendChild(startBtn);
  controlsRow.appendChild(stopBtn);
  controlsRow.appendChild(clearBtn);
  controlsRow.appendChild(refreshBtn);
  ipcCard.appendChild(controlsRow);

  const entriesList = el(doc, "div", "y7dt-list");
  ipcCard.appendChild(entriesList);
  root.appendChild(ipcCard);

  // Performance Waterfall card
  const perfCard = el(doc, "div", "y7dt-card");
  const perfHeader = el(doc, "div", "y7dt-header");
  perfHeader.appendChild(el(doc, "strong", "", "性能瀑布快照（按需采样）"));
  const refreshPerfBtn = el(doc, "button", "y7dt-btn", "刷新性能快照");
  refreshPerfBtn.type = "button";
  perfHeader.appendChild(refreshPerfBtn);
  perfCard.appendChild(perfHeader);

  const statGrid = el(doc, "div", "y7dt-grid");
  const makeStat = (label: string) => {
    const box = el(doc, "div", "y7dt-stat");
    box.appendChild(el(doc, "div", "y7dt-stat-label", label));
    const val = el(doc, "div", "y7dt-stat-value", "--");
    box.appendChild(val);
    statGrid.appendChild(box);
    return val;
  };
  const p50Val = makeStat("Event-Loop P50");
  const p95Val = makeStat("Event-Loop P95");
  const maxVal = makeStat("Event-Loop Max");
  const sourceVal = makeStat("采样来源");
  perfCard.appendChild(statGrid);

  const perfTableContainer = el(doc, "div");
  perfCard.appendChild(perfTableContainer);
  root.appendChild(perfCard);

  // Diagnostics Export card
  const exportCard = el(doc, "div", "y7dt-card");
  const exportRow = el(doc, "div", "y7dt-row");
  exportRow.appendChild(el(doc, "strong", "", "诊断报告导出（强制脱敏）"));
  const exportBtn = el(doc, "button", "y7dt-btn y7dt-btn-primary", "导出脱敏 JSON");
  exportBtn.type = "button";
  exportRow.appendChild(exportBtn);
  exportCard.appendChild(exportRow);
  const exportOutput = el(doc, "div", "y7dt-subtitle", "导出报告将自动脱敏所有 Token、密钥、Cookie、UIN/UID 与账号信息。");
  exportCard.appendChild(exportOutput);
  root.appendChild(exportCard);

  root.appendChild(statusEl);
  container.textContent = "";
  container.appendChild(root);

  const updateBadge = (state: DevtoolsState) => {
    const s = state.sniffer;
    if (s.active) {
      badgeEl.textContent = `监听中 · ${s.listenerCount} 监听 · ${s.entryCount}/${s.capacity}`;
      badgeEl.className = "y7dt-badge y7dt-badge-active";
    } else {
      badgeEl.textContent = `已停止 · ${s.listenerCount} 监听 · ${s.entryCount}/${s.capacity}`;
      badgeEl.className = "y7dt-badge";
    }
    stopBtn.disabled = !s.active;
  };

  const renderEntries = (entries: readonly CapturedIpcEntry[]) => {
    entriesList.textContent = "";
    if (entries.length === 0) {
      entriesList.appendChild(el(doc, "div", "y7dt-subtitle", "暂无已捕获的 IPC 记录"));
      return;
    }
    for (const entry of entries) {
      entriesList.appendChild(el(doc, "div", "y7dt-item", formatEntryLine(entry)));
    }
  };

  const renderPerf = (snapshot: PerfWaterfallSnapshot) => {
    p50Val.textContent = `${snapshot.eventLoop.p50Ms} ms`;
    p95Val.textContent = `${snapshot.eventLoop.p95Ms} ms`;
    maxVal.textContent = `${snapshot.eventLoop.maxMs} ms`;
    const sourceLabels: Record<PerfWaterfallSnapshot["eventLoop"]["source"], string> = {
      host: "宿主采样",
      "on-demand-probe": "按需探针",
      unavailable: "不可用",
    };
    sourceVal.textContent = sourceLabels[snapshot.eventLoop.source] ?? snapshot.eventLoop.source;

    perfTableContainer.textContent = "";
    if (snapshot.plugins.length === 0) {
      perfTableContainer.appendChild(el(doc, "div", "y7dt-subtitle", "暂无插件性能指标"));
      return;
    }

    const table = el(doc, "table", "y7dt-table");
    const thead = el(doc, "thead");
    const headRow = el(doc, "tr");
    for (const col of ["插件 ID", "调用数", "avgMs", "maxMs", "slowCalls", "throttled"]) {
      headRow.appendChild(el(doc, "th", "", col));
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = el(doc, "tbody");
    for (const row of snapshot.plugins) {
      const tr = el(doc, "tr");
      tr.appendChild(el(doc, "td", "", row.pluginId));
      tr.appendChild(el(doc, "td", "", String(row.invocations)));
      tr.appendChild(el(doc, "td", "", String(row.avgMs)));
      tr.appendChild(el(doc, "td", "", String(row.maxMs)));
      tr.appendChild(el(doc, "td", "", String(row.slowCalls)));
      tr.appendChild(el(doc, "td", "", String(row.throttled)));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    perfTableContainer.appendChild(table);
  };

  const clearFilter = () => {
    filterInput.value = "";
    setStatus("已清空过滤词");
  };

  const refresh = async () => {
    try {
      const state = await bridge.getState();
      if (disposed) return;
      updateBadge(state);
      const entries = await bridge.getEntries(state.config.maxEntries, filterInput.value);
      if (disposed) return;
      renderEntries(entries);
    } catch (err) {
      if (!disposed) {
        setStatus(err instanceof Error ? err.message : "刷新状态失败", true);
      }
    }
  };

  const refreshPerf = async () => {
    try {
      const snapshot = await bridge.getPerfSnapshot(20);
      if (disposed) return;
      renderPerf(snapshot);
      setStatus(`性能快照已更新（${snapshot.totalPlugins} 个插件）`);
    } catch (err) {
      if (!disposed) {
        setStatus(err instanceof Error ? err.message : "读取性能快照失败", true);
      }
    }
  };

  bind(filterInput, "keydown", (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === "Escape") {
      keyEvent.preventDefault();
      clearFilter();
    }
  });

  bind(startBtn, "click", () => {
    const dir =
      directionSelect.value === "up" || directionSelect.value === "down"
        ? directionSelect.value
        : "both";
    const filter = parseFilterInput(filterInput.value, dir);
    void bridge.startCapture(filter).then(async (res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "启动监听失败", true);
        return;
      }
      setStatus("已开启按需作用域监听");
      await refresh();
    });
  });

  bind(stopBtn, "click", () => {
    void bridge.stopCapture().then(async (res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "停止监听失败", true);
        return;
      }
      setStatus("已停止监听并卸载全部 IPC 监听器");
      await refresh();
    });
  });

  bind(clearBtn, "click", () => {
    void bridge.clearEntries().then(async (res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "清空缓冲区失败", true);
        return;
      }
      setStatus("已清空环形缓冲区");
      await refresh();
    });
  });

  bind(refreshBtn, "click", () => {
    void refresh();
  });

  bind(refreshPerfBtn, "click", () => {
    void refreshPerf();
  });

  bind(exportBtn, "click", () => {
    void bridge.exportDiagnostics(true).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "导出诊断报告失败", true);
        return;
      }
      exportOutput.textContent = res.filePath
        ? `已导出：${res.filePath} (${res.byteSize ?? 0} B)`
        : `已生成脱敏报告 (${res.byteSize ?? 0} B)`;
      setStatus("诊断报告导出完成");
    });
  });

  // Explicitly open panel on mount (still 0 IPC listeners until startCapture is invoked).
  void bridge
    .openPanel()
    .then(async (res) => {
      if (disposed) return;
      if (res.ok && res.data) {
        if (filterInput.value.length === 0 && res.data.config.defaultChannelFilter.length > 0) {
          filterInput.value = res.data.config.defaultChannelFilter;
        }
        updateBadge(res.data);
      }
      await refresh();
    })
    .catch(() => {
      // Keep UI interactive even if host bridge is unavailable.
    });

  return {
    refresh,
    refreshPerf,
    clearFilter,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of listeners) {
        off();
      }
      listeners.length = 0;
      void bridge.closePanel().catch(() => {
        // Best-effort close notification.
      });
      root.remove();
    },
  };
}

let activeCleanup: (() => void) | undefined;

export function activate(
  toolkit?: RendererToolkitApi,
  options: RendererActivateOptions = {},
): () => void {
  if (options.signal?.aborted) {
    return () => {};
  }
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = undefined;
  }
  if (typeof window === "undefined") {
    return () => {};
  }

  const winRecord = window as unknown as Record<string, unknown>;
  const bridge = toolkit
    ? createBridgeFromToolkit(toolkit)
    : (() => {
        const candidate = winRecord["y7ntDevtools"];
        if (candidate && typeof candidate === "object") {
          const b = candidate as DevtoolsBridge;
          if (typeof b.openPanel === "function" && typeof b.closePanel === "function") {
            return b;
          }
        }
        return undefined;
      })();

  if (!bridge) {
    return () => {};
  }

  let disposed = false;
  const mountedHandles = new Set<DevtoolsUIHandle>();

  const mountFn = (container: HTMLElement): DevtoolsUIHandle | undefined => {
    if (disposed || options.signal?.aborted) {
      return undefined;
    }
    const doc = container.ownerDocument ?? (typeof document !== "undefined" ? document : undefined);
    if (!doc) return undefined;
    const handle = mountDevtoolsUI(container, bridge, doc);
    mountedHandles.add(handle);
    const originalDispose = handle.dispose.bind(handle);
    handle.dispose = () => {
      mountedHandles.delete(handle);
      originalDispose();
    };
    return handle;
  };

  winRecord["__y7ntDevtoolsMount"] = mountFn;

  let onAbort: (() => void) | undefined;

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    if (onAbort && options.signal) {
      options.signal.removeEventListener("abort", onAbort);
      onAbort = undefined;
    }
    for (const handle of [...mountedHandles]) {
      handle.dispose();
    }
    mountedHandles.clear();
    void bridge.closePanel().catch(() => {
      // Best-effort close notification during teardown.
    });
    if (winRecord["__y7ntDevtoolsMount"] === mountFn) {
      delete winRecord["__y7ntDevtoolsMount"];
    }
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      for (const selector of [
        `style[${PLUGIN_STYLE_ATTR}="${PLUGIN_ID}"]`,
        `style[${UI_DATA_ATTR}="${UI_STYLE_ID}"]`,
      ]) {
        const nodes = document.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          nodes[i]?.remove();
        }
      }
    }
    if (activeCleanup === cleanup) {
      activeCleanup = undefined;
    }
  };

  if (options.signal) {
    onAbort = () => cleanup();
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  activeCleanup = cleanup;
  return cleanup;
}

export function deactivate(): void {
  activeCleanup?.();
}

export default {
  activate,
  deactivate,
};
