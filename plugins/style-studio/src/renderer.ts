import type { RendererToolkitApi } from "@y7nt/sdk";
import {
  DEFAULT_STYLE_CONFIG,
  STYLE_DATA_ATTR,
  STYLE_STUDIO_IPC_CHANNELS,
  type SnippetSummary,
  type StylePayload,
  type StyleStudioActionResult,
  type StyleStudioBridge,
  type StyleStudioConfig,
  type StyleStudioState,
  type StyleStudioUpdatePayload,
} from "./types";

const PLUGIN_ID = "y7nt-style-studio";
const PLUGIN_STYLE_ATTR = "data-y7nt-plugin";
const UI_STYLE_ID = "y7nt-style-studio:ui";
const UI_DATA_ATTR = "data-y7nt-style-ui";

export interface RendererActivateOptions {
  signal?: AbortSignal;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createBridgeFromToolkit(toolkit: RendererToolkitApi): StyleStudioBridge {
  const invokeFn =
    typeof toolkit.invoke === "function"
      ? toolkit.invoke.bind(toolkit)
      : toolkit.ipc?.invoke?.bind(toolkit.ipc);
  const onFn =
    typeof toolkit.on === "function"
      ? toolkit.on.bind(toolkit)
      : toolkit.ipc?.on?.bind(toolkit.ipc);
  const call = <T>(channel: string, ...args: unknown[]): Promise<T> => {
    if (!invokeFn) {
      return Promise.reject(new Error("IPC invoke unavailable"));
    }
    return invokeFn(channel, ...args) as Promise<T>;
  };

  return Object.freeze({
    getState: () => call<StyleStudioState>(STYLE_STUDIO_IPC_CHANNELS.getState),
    saveSnippet: (name: string, content: string) =>
      call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.saveSnippet, name, content),
    deleteSnippet: (name: string) =>
      call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.deleteSnippet, name),
    setSnippetEnabled: (name: string, enabled: boolean) =>
      call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.setSnippetEnabled, name, enabled),
    reorderSnippets: (order: readonly string[]) =>
      call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.reorderSnippets, [...order]),
    updateConfig: (partial: Partial<StyleStudioConfig>) =>
      call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.updateConfig, partial),
    resetStyles: () => call<StyleStudioActionResult>(STYLE_STUDIO_IPC_CHANNELS.resetStyles),
    onStylesUpdated: (handler: (payload: StyleStudioUpdatePayload) => void): (() => void) => {
      if (!onFn) return () => {};
      return onFn(STYLE_STUDIO_IPC_CHANNELS.stylesUpdated, (payload) => {
        if (isRecordValue(payload)) {
          handler(payload as unknown as StyleStudioUpdatePayload);
        }
      });
    },
  });
}

export function applyStylePayloads(doc: Document, payloads: readonly StylePayload[]): void {
  const head = doc.head ?? doc.documentElement;
  if (!head) return;

  const existing = new Map<string, Element>();
  const currentNodes = head.querySelectorAll(`style[${STYLE_DATA_ATTR}]`);
  for (let i = 0; i < currentNodes.length; i++) {
    const el = currentNodes[i];
    if (!el) continue;
    const id = el.getAttribute(STYLE_DATA_ATTR);
    if (id) {
      existing.set(id, el);
    }
  }

  const keepIds = new Set<string>();
  for (const payload of payloads) {
    keepIds.add(payload.id);
    const current = existing.get(payload.id);
    if (current) {
      current.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
      if (current.textContent !== payload.css) {
        current.textContent = payload.css;
      }
      continue;
    }
    const styleEl = doc.createElement("style");
    styleEl.setAttribute(STYLE_DATA_ATTR, payload.id);
    styleEl.setAttribute(PLUGIN_STYLE_ATTR, PLUGIN_ID);
    styleEl.textContent = payload.css;
    head.appendChild(styleEl);
  }

  for (const [id, el] of existing.entries()) {
    if (!keepIds.has(id)) {
      el.remove();
    }
  }
}

export function clearAllStyles(doc: Document): number {
  const nodes = doc.querySelectorAll(`style[${STYLE_DATA_ATTR}]`);
  let removed = 0;
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!el) continue;
    el.remove();
    removed++;
  }
  return removed;
}

export function isEmergencyResetShortcut(event: KeyboardEvent): boolean {
  const hasModifier = Boolean(event.ctrlKey || event.metaKey);
  const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
  return hasModifier && Boolean(event.shiftKey) && key === "r";
}

export function installStyleStudioRuntime(
  doc: Document,
  bridge: StyleStudioBridge,
  win?: Window,
  options: RendererActivateOptions = {},
): () => void {
  const targetWindow = win ?? doc.defaultView ?? undefined;
  let disposed = false;

  const unsubscribe = bridge.onStylesUpdated((payload) => {
    if (disposed || options.signal?.aborted) return;
    if (payload.reset) {
      clearAllStyles(doc);
      return;
    }
    applyStylePayloads(doc, payload.styles);
  });

  const handleKeydown = (event: Event) => {
    if (disposed || options.signal?.aborted) return;
    const keyEvent = event as KeyboardEvent;
    if (!isEmergencyResetShortcut(keyEvent)) return;
    keyEvent.preventDefault();
    clearAllStyles(doc);
    void bridge.resetStyles().catch(() => {
      // Local styles are already cleared even if host IPC fails.
    });
  };

  if (targetWindow) {
    targetWindow.addEventListener("keydown", handleKeydown, true);
  }

  void bridge
    .getState()
    .then((state) => {
      if (disposed || options.signal?.aborted) return;
      if (state.reset) {
        clearAllStyles(doc);
      } else {
        applyStylePayloads(doc, state.styles);
      }
    })
    .catch(() => {
      // Keep UI functional even if initial state fetch fails.
    });

  return () => {
    disposed = true;
    unsubscribe();
    if (targetWindow) {
      targetWindow.removeEventListener("keydown", handleKeydown, true);
    }
  };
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
    ".y7ss-root {",
    "  display: flex;",
    "  flex-direction: column;",
    "  gap: 14px;",
    "  padding: 16px;",
    "  color: var(--text_primary, #e6e8ec);",
    "  background: var(--bg_bottom_standard, #1b1d22);",
    "  border-radius: 12px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.1));",
    "  font-family: inherit;",
    "}",
    ".y7ss-header {",
    "  display: flex;",
    "  align-items: center;",
    "  justify-content: space-between;",
    "  gap: 12px;",
    "}",
    ".y7ss-title { margin: 0; font-size: 16px; font-weight: 600; }",
    ".y7ss-subtitle { margin: 2px 0 0; font-size: 12px; color: var(--text_secondary, #9aa0a6); }",
    ".y7ss-card {",
    "  display: flex;",
    "  flex-direction: column;",
    "  gap: 10px;",
    "  padding: 12px;",
    "  border-radius: 10px;",
    "  background: var(--bg_top_light, rgba(255,255,255,0.04));",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.08));",
    "}",
    ".y7ss-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }",
    ".y7ss-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }",
    ".y7ss-field label { color: var(--text_secondary, #9aa0a6); }",
    ".y7ss-input, .y7ss-textarea {",
    "  box-sizing: border-box;",
    "  width: 100%;",
    "  padding: 6px 8px;",
    "  border-radius: 6px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.16));",
    "  background: var(--fill_light_primary, rgba(0,0,0,0.22));",
    "  color: var(--text_primary, #e6e8ec);",
    "  font-size: 12px;",
    "}",
    ".y7ss-textarea { min-height: 120px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; }",
    ".y7ss-btn {",
    "  padding: 5px 10px;",
    "  border-radius: 6px;",
    "  border: 1px solid var(--border_standard, rgba(255,255,255,0.16));",
    "  background: var(--fill_light_primary, rgba(255,255,255,0.06));",
    "  color: var(--text_primary, #e6e8ec);",
    "  font-size: 12px;",
    "  cursor: pointer;",
    "}",
    ".y7ss-btn-primary { background: var(--brand_standard, #0099ff); border-color: transparent; color: #ffffff; }",
    ".y7ss-btn-danger { color: var(--feedback_error, #ff5f56); border-color: var(--feedback_error, #ff5f56); }",
    ".y7ss-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }",
    ".y7ss-snippet-list { display: flex; flex-direction: column; gap: 6px; }",
    ".y7ss-snippet-item {",
    "  display: flex;",
    "  align-items: center;",
    "  justify-content: space-between;",
    "  gap: 8px;",
    "  padding: 6px 8px;",
    "  border-radius: 8px;",
    "  background: var(--fill_light_primary, rgba(0,0,0,0.18));",
    "}",
    ".y7ss-status { font-size: 12px; color: var(--text_secondary, #9aa0a6); min-height: 16px; }",
    ".y7ss-status-err { color: var(--feedback_error, #ff5f56); }",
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

export interface StyleStudioUIHandle {
  refresh(): Promise<void>;
  dispose(): void;
}

export function mountStyleStudioUI(
  container: HTMLElement,
  bridge: StyleStudioBridge,
  doc: Document = container.ownerDocument,
): StyleStudioUIHandle {
  ensureUiStyles(doc);

  let disposed = false;
  let state: StyleStudioState = {
    config: { ...DEFAULT_STYLE_CONFIG },
    snippets: [],
    snippetContents: {},
    styles: [],
    warnings: [],
  };

  const listeners: Array<() => void> = [];
  const bind = (target: EventTarget, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    listeners.push(() => target.removeEventListener(type, handler));
  };

  const root = el(doc, "div", "y7ss-root");
  const header = el(doc, "div", "y7ss-header");
  const titleBox = el(doc, "div");
  titleBox.appendChild(el(doc, "h2", "y7ss-title", "Y7NT Style Studio 样式工坊"));
  titleBox.appendChild(el(doc, "p", "y7ss-subtitle", "Tier 0 安全模式 · CSS 片段热重载 · Ctrl+Shift+R 紧急重置"));
  header.appendChild(titleBox);

  const resetBtn = el(doc, "button", "y7ss-btn y7ss-btn-danger", "紧急重置样式");
  resetBtn.type = "button";
  header.appendChild(resetBtn);
  root.appendChild(header);

  const statusEl = el(doc, "div", "y7ss-status", "");
  const setStatus = (msg: string, isError = false) => {
    statusEl.textContent = msg;
    statusEl.className = isError ? "y7ss-status y7ss-status-err" : "y7ss-status";
  };

  // Theme variables card
  const varsCard = el(doc, "div", "y7ss-card");
  varsCard.appendChild(el(doc, "strong", "", "主题变量与本地壁纸"));
  const grid = el(doc, "div", "y7ss-grid");

  const makeInputField = (labelText: string, type: string, placeholder = "") => {
    const wrap = el(doc, "div", "y7ss-field");
    wrap.appendChild(el(doc, "label", "", labelText));
    const input = el(doc, "input", "y7ss-input");
    input.type = type;
    if (placeholder) input.placeholder = placeholder;
    wrap.appendChild(input);
    grid.appendChild(wrap);
    return input;
  };

  const fontFamilyInput = makeInputField("字体家族", "text", "Microsoft YaHei, sans-serif");
  const fontSizeInput = makeInputField("基准字号 (10-28px)", "number");
  fontSizeInput.min = "10";
  fontSizeInput.max = "28";
  const bubbleRadiusInput = makeInputField("气泡圆角 (0-28px)", "number");
  bubbleRadiusInput.min = "0";
  bubbleRadiusInput.max = "28";
  const accentColorInput = makeInputField("强调色", "text", "#0099ff");
  const wallpaperPathInput = makeInputField("本地壁纸路径", "text", "local:///path/to/wallpaper.png");
  const wallpaperOpacityInput = makeInputField("壁纸不透明度 (0-1)", "number");
  wallpaperOpacityInput.min = "0";
  wallpaperOpacityInput.max = "1";
  wallpaperOpacityInput.step = "0.05";

  varsCard.appendChild(grid);
  const saveConfigBtn = el(doc, "button", "y7ss-btn y7ss-btn-primary", "应用主题设置");
  saveConfigBtn.type = "button";
  const configRow = el(doc, "div", "y7ss-row");
  configRow.appendChild(saveConfigBtn);
  varsCard.appendChild(configRow);
  root.appendChild(varsCard);

  // Snippets list card
  const listCard = el(doc, "div", "y7ss-card");
  listCard.appendChild(el(doc, "strong", "", "CSS 代码片段"));
  const snippetListEl = el(doc, "div", "y7ss-snippet-list");
  listCard.appendChild(snippetListEl);
  root.appendChild(listCard);

  // Editor card
  const editorCard = el(doc, "div", "y7ss-card");
  editorCard.appendChild(el(doc, "strong", "", "新建 / 编辑片段"));
  const nameInput = el(doc, "input", "y7ss-input");
  nameInput.type = "text";
  nameInput.placeholder = "例如：custom-theme.css";
  const cssTextarea = el(doc, "textarea", "y7ss-textarea");
  cssTextarea.placeholder = "/* 输入安全的 CSS 样式规则 */";
  const saveSnippetBtn = el(doc, "button", "y7ss-btn y7ss-btn-primary", "保存片段");
  saveSnippetBtn.type = "button";
  const editorRow = el(doc, "div", "y7ss-row");
  editorRow.appendChild(saveSnippetBtn);
  editorCard.appendChild(nameInput);
  editorCard.appendChild(cssTextarea);
  editorCard.appendChild(editorRow);
  root.appendChild(editorCard);
  root.appendChild(statusEl);

  container.textContent = "";
  container.appendChild(root);

  const syncConfigInputs = (cfg: StyleStudioConfig) => {
    fontFamilyInput.value = cfg.fontFamily;
    fontSizeInput.value = String(cfg.fontSizePx);
    bubbleRadiusInput.value = String(cfg.bubbleRadiusPx);
    accentColorInput.value = cfg.accentColor;
    wallpaperPathInput.value = cfg.wallpaperPath;
    wallpaperOpacityInput.value = String(cfg.wallpaperOpacity);
  };

  const renderSnippetList = (snippets: readonly SnippetSummary[]) => {
    snippetListEl.textContent = "";
    if (snippets.length === 0) {
      snippetListEl.appendChild(el(doc, "div", "y7ss-subtitle", "暂无 .css 代码片段"));
      return;
    }

    const enabledNames = snippets.filter((s) => s.enabled).map((s) => s.name);

    for (const snippet of snippets) {
      const item = el(doc, "div", "y7ss-snippet-item");
      const left = el(doc, "div", "y7ss-row");
      const checkbox = el(doc, "input");
      checkbox.type = "checkbox";
      checkbox.checked = snippet.enabled;
      left.appendChild(checkbox);
      left.appendChild(el(doc, "span", "", snippet.name));
      left.appendChild(el(doc, "span", "y7ss-subtitle", `${snippet.sizeBytes} B`));
      item.appendChild(left);

      const actions = el(doc, "div", "y7ss-row");
      const upBtn = el(doc, "button", "y7ss-btn", "上移");
      upBtn.type = "button";
      const downBtn = el(doc, "button", "y7ss-btn", "下移");
      downBtn.type = "button";
      const editBtn = el(doc, "button", "y7ss-btn", "编辑");
      editBtn.type = "button";
      const delBtn = el(doc, "button", "y7ss-btn y7ss-btn-danger", "删除");
      delBtn.type = "button";

      const enabledIdx = enabledNames.indexOf(snippet.name);
      upBtn.disabled = !snippet.enabled || enabledIdx <= 0;
      downBtn.disabled = !snippet.enabled || enabledIdx < 0 || enabledIdx >= enabledNames.length - 1;

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      item.appendChild(actions);
      snippetListEl.appendChild(item);

      checkbox.addEventListener("change", () => {
        void bridge.setSnippetEnabled(snippet.name, checkbox.checked).then((res) => {
          if (disposed) return;
          if (!res.ok) {
            setStatus(res.error ?? "切换片段状态失败", true);
            checkbox.checked = !checkbox.checked;
            return;
          }
          if (res.state) applyState(res.state);
          setStatus(`已${checkbox.checked ? "启用" : "停用"} ${snippet.name}`);
        });
      });

      upBtn.addEventListener("click", () => {
        if (enabledIdx <= 0) return;
        const nextOrder = [...enabledNames];
        const prev = nextOrder[enabledIdx - 1];
        const curr = nextOrder[enabledIdx];
        if (!prev || !curr) return;
        nextOrder[enabledIdx - 1] = curr;
        nextOrder[enabledIdx] = prev;
        void bridge.reorderSnippets(nextOrder).then((res) => {
          if (disposed) return;
          if (!res.ok) {
            setStatus(res.error ?? "排序失败", true);
            return;
          }
          if (res.state) applyState(res.state);
          setStatus(`已调整 ${snippet.name} 顺序`);
        });
      });

      downBtn.addEventListener("click", () => {
        if (enabledIdx < 0 || enabledIdx >= enabledNames.length - 1) return;
        const nextOrder = [...enabledNames];
        const next = nextOrder[enabledIdx + 1];
        const curr = nextOrder[enabledIdx];
        if (!next || !curr) return;
        nextOrder[enabledIdx + 1] = curr;
        nextOrder[enabledIdx] = next;
        void bridge.reorderSnippets(nextOrder).then((res) => {
          if (disposed) return;
          if (!res.ok) {
            setStatus(res.error ?? "排序失败", true);
            return;
          }
          if (res.state) applyState(res.state);
          setStatus(`已调整 ${snippet.name} 顺序`);
        });
      });

      editBtn.addEventListener("click", () => {
        nameInput.value = snippet.name;
        cssTextarea.value = state.snippetContents[snippet.name] ?? "";
        setStatus(`正在编辑 ${snippet.name}`);
      });

      delBtn.addEventListener("click", () => {
        void bridge.deleteSnippet(snippet.name).then((res) => {
          if (disposed) return;
          if (!res.ok) {
            setStatus(res.error ?? "删除失败", true);
            return;
          }
          if (res.state) applyState(res.state);
          setStatus(`已删除 ${snippet.name}`);
        });
      });
    }
  };

  const applyState = (next: StyleStudioState) => {
    state = next;
    syncConfigInputs(next.config);
    renderSnippetList(next.snippets);
    if (next.reset) {
      clearAllStyles(doc);
    } else {
      applyStylePayloads(doc, next.styles);
    }
  };

  const refresh = async () => {
    try {
      const next = await bridge.getState();
      if (!disposed) {
        applyState(next);
      }
    } catch (err) {
      if (!disposed) {
        setStatus(err instanceof Error ? err.message : "加载状态失败", true);
      }
    }
  };

  bind(saveConfigBtn, "click", () => {
    const partial: Partial<StyleStudioConfig> = {
      fontFamily: fontFamilyInput.value,
      fontSizePx: Number(fontSizeInput.value),
      bubbleRadiusPx: Number(bubbleRadiusInput.value),
      accentColor: accentColorInput.value,
      wallpaperPath: wallpaperPathInput.value,
      wallpaperOpacity: Number(wallpaperOpacityInput.value),
    };
    void bridge.updateConfig(partial).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "保存配置失败", true);
        return;
      }
      if (res.state) applyState(res.state);
      setStatus("主题设置已应用");
    });
  });

  bind(saveSnippetBtn, "click", () => {
    const name = nameInput.value.trim();
    const content = cssTextarea.value;
    void bridge.saveSnippet(name, content).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "保存片段失败", true);
        return;
      }
      if (res.state) applyState(res.state);
      setStatus(`已保存 ${name}`);
    });
  });

  bind(resetBtn, "click", () => {
    clearAllStyles(doc);
    void bridge.resetStyles().then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setStatus(res.error ?? "重置失败", true);
        return;
      }
      if (res.state) applyState(res.state);
      setStatus("已执行紧急样式重置");
    });
  });

  const unsubscribe = bridge.onStylesUpdated((payload) => {
    if (disposed) return;
    state = {
      ...state,
      config: payload.config,
      snippets: payload.snippets,
      styles: payload.styles,
      warnings: payload.warnings,
      reset: payload.reset,
    };
    syncConfigInputs(payload.config);
    renderSnippetList(payload.snippets);
    if (payload.reset) {
      clearAllStyles(doc);
    } else {
      applyStylePayloads(doc, payload.styles);
    }
    // Refresh snippetContents so clicking "编辑" after external fs.watch changes loads latest CSS.
    void bridge
      .getState()
      .then((latest) => {
        if (disposed) return;
        state = { ...state, snippetContents: latest.snippetContents };
      })
      .catch(() => {
        // Ignore transient IPC refresh failures; next explicit refresh/edit retries.
      });
  });

  void refresh();

  return {
    refresh,
    dispose() {
      disposed = true;
      unsubscribe();
      for (const off of listeners) {
        off();
      }
      listeners.length = 0;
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
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const winRecord = window as unknown as Record<string, unknown>;
  const bridge = toolkit
    ? createBridgeFromToolkit(toolkit)
    : (() => {
        const candidate = winRecord["y7ntStyleStudio"];
        if (candidate && typeof candidate === "object") {
          const b = candidate as StyleStudioBridge;
          if (typeof b.getState === "function" && typeof b.onStylesUpdated === "function") {
            return b;
          }
        }
        return undefined;
      })();

  if (!bridge) {
    return () => {};
  }

  const doc = document;
  let disposed = false;
  const mountedHandles = new Set<StyleStudioUIHandle>();
  const disposeRuntime = installStyleStudioRuntime(doc, bridge, window, options);

  const mountFn = (container: HTMLElement): StyleStudioUIHandle => {
    const targetDoc = container.ownerDocument ?? doc;
    const handle = mountStyleStudioUI(container, bridge, targetDoc);
    mountedHandles.add(handle);
    const originalDispose = handle.dispose.bind(handle);
    handle.dispose = () => {
      mountedHandles.delete(handle);
      originalDispose();
    };
    return handle;
  };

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
    disposeRuntime();
    clearAllStyles(doc);
    if (typeof doc.querySelectorAll === "function") {
      for (const selector of [
        `style[${PLUGIN_STYLE_ATTR}="${PLUGIN_ID}"]`,
        `style[${UI_DATA_ATTR}="${UI_STYLE_ID}"]`,
      ]) {
        const nodes = doc.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          nodes[i]?.remove();
        }
      }
    }
    if (winRecord["__y7ntStyleStudioDispose"] === cleanup) {
      delete winRecord["__y7ntStyleStudioDispose"];
    }
    if (winRecord["__y7ntStyleStudioMount"] === mountFn) {
      delete winRecord["__y7ntStyleStudioMount"];
    }
    if (activeCleanup === cleanup) {
      activeCleanup = undefined;
    }
  };

  winRecord["__y7ntStyleStudioDispose"] = cleanup;
  winRecord["__y7ntStyleStudioMount"] = mountFn;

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
