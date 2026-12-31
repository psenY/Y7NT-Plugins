/**
 * `y7nt-utilities` renderer entrypoint.
 *
 * Strictly safe & user-triggered:
 * - Safe DOM construction only: built exclusively via `createElement` + `textContent`
 *   (no raw HTML string sinks).
 * - Zero background tasks, zero periodic timers, zero automatic requests.
 * - Selection-based floating translate button (only when `enableTranslate === true`).
 * - Image context menu action for 100% local QR decoding (`BarcodeDetector`) and
 *   optional canvas-based local quick-save.
 */

import type { RendererToolkitApi } from "@y7nt/sdk";
import {
  DEFAULT_UTILITIES_CONFIG,
  UTILITIES_IPC_CHANNELS,
  type PublicUtilitiesConfig,
  normalizePublicConfig,
  redactConfigForRenderer,
} from "./config";
import { type QrGlobalLike, type QrOpenUrlResult, checkQrUrlForOpen, decodeQrLocal } from "./qr";
import type { QuickSaveResult } from "./quick-save";
import type { TranslateResult } from "./translate";

export interface QuickSaveRequest {
  filename: string;
  data: Uint8Array;
  fallbackExt?: string;
}

export interface UtilitiesPreloadBridge {
  getConfig(): Promise<PublicUtilitiesConfig>;
  onConfigUpdated(handler: (next: PublicUtilitiesConfig) => void): () => void;
  translate(text: string, targetLang?: string): Promise<TranslateResult>;
  openQrUrl(url: string): Promise<QrOpenUrlResult>;
  quickSave(req: QuickSaveRequest): Promise<QuickSaveResult>;
}

export interface RendererActivateOptions {
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function createBridgeFromToolkit(
  toolkit: RendererToolkitApi,
): UtilitiesPreloadBridge {
  const invokeFn =
    typeof toolkit.invoke === "function"
      ? toolkit.invoke.bind(toolkit)
      : toolkit.ipc?.invoke?.bind(toolkit.ipc);
  const onFn =
    typeof toolkit.on === "function"
      ? toolkit.on.bind(toolkit)
      : toolkit.ipc?.on?.bind(toolkit.ipc);

  return Object.freeze({
    async getConfig(): Promise<PublicUtilitiesConfig> {
      if (!invokeFn) return redactConfigForRenderer(DEFAULT_UTILITIES_CONFIG);
      const res = await invokeFn(UTILITIES_IPC_CHANNELS.GET_CONFIG);
      return normalizePublicConfig(isRecord(res) ? res : null);
    },

    onConfigUpdated(handler: (next: PublicUtilitiesConfig) => void): () => void {
      if (!onFn) return () => {};
      return onFn(UTILITIES_IPC_CHANNELS.CONFIG_UPDATED, (payload) => {
        handler(normalizePublicConfig(isRecord(payload) ? payload : null));
      });
    },

    async translate(text: string, targetLang?: string): Promise<TranslateResult> {
      if (typeof text !== "string" || text.trim().length === 0) {
        return {
          ok: false,
          reason: "empty-text",
          message: "Cannot translate empty text.",
        };
      }
      if (!invokeFn) {
        return {
          ok: false,
          reason: "invalid-response",
          message: "IPC invoke unavailable.",
        };
      }
      const res = await invokeFn(UTILITIES_IPC_CHANNELS.TRANSLATE, text, targetLang);
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as TranslateResult;
      }
      return {
        ok: false,
        reason: "invalid-response",
        message: "Unexpected translate response from main process.",
      };
    },

    async openQrUrl(url: string): Promise<QrOpenUrlResult> {
      const check = checkQrUrlForOpen(url);
      if (!check.allowed) {
        return { ok: false, reason: check.reason };
      }
      if (!invokeFn) {
        return { ok: false, reason: "ipc-unavailable" };
      }
      const res = await invokeFn(UTILITIES_IPC_CHANNELS.OPEN_QR_URL, check.url);
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as QrOpenUrlResult;
      }
      return { ok: false, reason: "invalid-response" };
    },

    async quickSave(req: QuickSaveRequest): Promise<QuickSaveResult> {
      if (!req || typeof req.filename !== "string" || !(req.data instanceof Uint8Array)) {
        return {
          ok: false,
          reason: "empty-data",
          message: "Invalid quick-save request.",
        };
      }
      if (!invokeFn) {
        return {
          ok: false,
          reason: "io-error",
          message: "IPC invoke unavailable.",
        };
      }
      const res = await invokeFn(UTILITIES_IPC_CHANNELS.QUICK_SAVE, {
        filename: req.filename,
        data: req.data,
        fallbackExt: req.fallbackExt,
      });
      if (isRecord(res) && typeof res.ok === "boolean") {
        return res as unknown as QuickSaveResult;
      }
      return {
        ok: false,
        reason: "io-error",
        message: "Unexpected quick-save response from main process.",
      };
    },
  });
}

export interface UtilitiesRendererHandle {
  dispose(): void;
}

interface RendererMountDeps {
  bridge?: UtilitiesPreloadBridge;
  doc?: Document;
  win?: Window;
  qrEnv?: QrGlobalLike;
  signal?: AbortSignal;
}

const ROOT_ATTR = "data-y7nt-utilities-ui";

function getGlobalBridge(): UtilitiesPreloadBridge | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const holder = window as unknown as { y7ntUtilities?: UtilitiesPreloadBridge };
  return holder.y7ntUtilities;
}

function clampPosition(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  pad = 12,
): { left: string; top: string } {
  const safeX = Math.max(pad, Math.min(x, Math.max(pad, viewportW - 220)));
  const safeY = Math.max(pad, Math.min(y, Math.max(pad, viewportH - 160)));
  return { left: `${Math.round(safeX)}px`, top: `${Math.round(safeY)}px` };
}

function prefersLightScheme(win?: Window): boolean {
  try {
    if (win && typeof win.matchMedia === "function") {
      return win.matchMedia("(prefers-color-scheme: light)").matches;
    }
  } catch {
    // Fallback to dark CSS variable defaults.
  }
  return false;
}

function applyPanelStyle(el: HTMLElement, left: string, top: string, light = false): void {
  el.style.position = "fixed";
  el.style.left = left;
  el.style.top = top;
  el.style.zIndex = "2147483000";
  el.style.background = light
    ? "var(--bg_bottom_standard, #ffffff)"
    : "var(--bg_bottom_standard, #1e2028)";
  el.style.color = light
    ? "var(--text_primary, #1f2329)"
    : "var(--text_primary, #f2f4f8)";
  el.style.border = light
    ? "1px solid var(--border_standard, rgba(31,35,40,0.16))"
    : "1px solid var(--border_standard, rgba(255,255,255,0.16))";
  el.style.borderRadius = "8px";
  el.style.padding = "8px 10px";
  el.style.boxShadow = light
    ? "0 8px 24px rgba(15,23,42,0.16)"
    : "0 8px 24px rgba(0,0,0,0.35)";
  el.style.fontFamily = "system-ui, -apple-system, sans-serif";
  el.style.fontSize = "12px";
  el.style.lineHeight = "1.45";
  el.style.maxWidth = "320px";
  el.style.wordBreak = "break-word";
}

function createActionButton(doc: Document, label: string, light = false): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.style.cursor = "pointer";
  btn.style.border = light
    ? "1px solid var(--border_standard, rgba(31,35,40,0.2))"
    : "1px solid var(--border_standard, rgba(255,255,255,0.2))";
  btn.style.background = light
    ? "var(--fill_light_primary, #f2f4f7)"
    : "var(--fill_light_primary, #2d3242)";
  btn.style.color = light
    ? "var(--text_primary, #1f2329)"
    : "var(--text_primary, #f2f4f8)";
  btn.style.borderRadius = "6px";
  btn.style.padding = "4px 8px";
  btn.style.fontSize = "12px";
  btn.style.marginRight = "6px";
  btn.style.marginTop = "4px";
  return btn;
}

function deriveImageFilename(img: HTMLImageElement): string {
  const raw = img.currentSrc || img.src || "";
  if (raw.startsWith("data:") || raw.startsWith("blob:")) {
    return `y7nt-image-${Date.now()}.png`;
  }
  try {
    const parsed = new URL(raw);
    const tail = parsed.pathname.split("/").filter((s) => s.length > 0).pop() ?? "";
    if (tail.length > 0) {
      return tail;
    }
  } catch {
    // Fall back to timestamped PNG name.
  }
  return `y7nt-image-${Date.now()}.png`;
}

async function extractImagePngBytes(
  doc: Document,
  img: HTMLImageElement,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; message: string }> {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width <= 0 || height <= 0) {
    return { ok: false, message: "图片尚未加载完成，无法保存。" };
  }

  const canvas = doc.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) {
    return { ok: false, message: "当前环境不支持本地 Canvas 导出。" };
  }

  try {
    ctx2d.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), "image/png");
    });
    if (!blob) {
      return { ok: false, message: "无法导出图片数据。" };
    }
    const arrayBuffer = await blob.arrayBuffer();
    return { ok: true, bytes: new Uint8Array(arrayBuffer) };
  } catch {
    return { ok: false, message: "跨域图片受浏览器安全策略限制，无法本地导出。" };
  }
}

export function mountUtilitiesRenderer(
  deps: RendererMountDeps = {},
): UtilitiesRendererHandle {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win = deps.win ?? (typeof window !== "undefined" ? window : undefined);
  const bridge = deps.bridge ?? getGlobalBridge();

  if (!doc || !win) {
    return { dispose: () => undefined };
  }

  const signal = deps.signal;
  if (signal?.aborted) {
    return { dispose: () => undefined };
  }

  let config: PublicUtilitiesConfig = redactConfigForRenderer(DEFAULT_UTILITIES_CONFIG);
  let activeOverlay: HTMLElement | undefined;
  let disposed = false;
  const isInactive = (): boolean => disposed || Boolean(signal?.aborted);

  const removeOverlay = (): void => {
    if (activeOverlay) {
      activeOverlay.remove();
      activeOverlay = undefined;
    }
  };

  const isInsideOverlay = (target: EventTarget | null): boolean => {
    if (!activeOverlay || !target) {
      return false;
    }
    return activeOverlay.contains(target as Node);
  };

  const copyTextSafe = async (text: string, feedbackBtn: HTMLButtonElement): Promise<void> => {
    try {
      if (win.navigator?.clipboard && typeof win.navigator.clipboard.writeText === "function") {
        await win.navigator.clipboard.writeText(text);
        feedbackBtn.textContent = "已复制";
      } else {
        feedbackBtn.textContent = "剪贴板不可用";
      }
    } catch {
      feedbackBtn.textContent = "复制失败";
    }
  };

  const showResultPopover = (
    x: number,
    y: number,
    title: string,
    bodyText: string,
    extraActions: HTMLElement[] = [],
  ): void => {
    removeOverlay();
    const light = prefersLightScheme(win);
    const pos = clampPosition(x, y, win.innerWidth || 1024, win.innerHeight || 768);
    const panel = doc.createElement("div");
    panel.setAttribute(ROOT_ATTR, "popover");
    applyPanelStyle(panel, pos.left, pos.top, light);

    const header = doc.createElement("div");
    header.textContent = title;
    header.style.fontWeight = "600";
    header.style.marginBottom = "4px";
    panel.appendChild(header);

    const content = doc.createElement("div");
    content.textContent = bodyText;
    content.style.whiteSpace = "pre-wrap";
    content.style.marginBottom = "6px";
    panel.appendChild(content);

    const actions = doc.createElement("div");
    for (const action of extraActions) {
      actions.appendChild(action);
    }

    const closeBtn = createActionButton(doc, "关闭", light);
    closeBtn.addEventListener("click", () => removeOverlay());
    actions.appendChild(closeBtn);

    panel.appendChild(actions);
    doc.body.appendChild(panel);
    activeOverlay = panel;
  };

  const showSelectionTranslateButton = (selectedText: string, x: number, y: number): void => {
    if (!config.enableTranslate || !bridge) {
      return;
    }
    removeOverlay();
    const light = prefersLightScheme(win);
    const pos = clampPosition(x, y, win.innerWidth || 1024, win.innerHeight || 768);
    const wrap = doc.createElement("div");
    wrap.setAttribute(ROOT_ATTR, "selection");
    applyPanelStyle(wrap, pos.left, pos.top, light);
    wrap.style.padding = "4px";

    const btn = createActionButton(doc, "翻译", light);
    btn.style.marginTop = "0";
    btn.style.marginRight = "0";
    btn.addEventListener("click", () => {
      btn.disabled = true;
      btn.textContent = "翻译中...";
      void bridge.translate(selectedText).then((result) => {
        if (disposed) {
          return;
        }
        if (result.ok) {
          const copyBtn = createActionButton(doc, "复制", light);
          copyBtn.addEventListener("click", () => {
            void copyTextSafe(result.translatedText, copyBtn);
          });
          showResultPopover(
            x,
            y,
            `翻译结果 (${result.provider} → ${result.targetLang})`,
            result.translatedText,
            [copyBtn],
          );
        } else {
          showResultPopover(x, y, "翻译失败", result.message);
        }
      });
    });

    wrap.appendChild(btn);
    doc.body.appendChild(wrap);
    activeOverlay = wrap;
  };

  const handleImageQrDecode = async (img: HTMLImageElement, x: number, y: number): Promise<void> => {
    const result = await decodeQrLocal(img, {
      enabled: config.enableQrDecode,
      env: deps.qrEnv,
    });
    if (isInactive()) {
      return;
    }
    if (!result.ok) {
      showResultPopover(x, y, "本地二维码识别", result.message);
      return;
    }
    if (!result.found || result.results.length === 0) {
      showResultPopover(x, y, "本地二维码识别", "未在图片中检测到二维码。");
      return;
    }

    const first = result.results[0];
    if (!first) {
      return;
    }
    const extraActions: HTMLElement[] = [];
    const light = prefersLightScheme(win);

    if (first.isSafeUrl && first.safeUrl && bridge) {
      const openBtn = createActionButton(doc, "安全打开链接", light);
      openBtn.addEventListener("click", () => {
        void bridge.openQrUrl(first.safeUrl!).then((openRes) => {
          if (!openRes.ok && !disposed) {
            showResultPopover(x, y, "打开链接已阻止", openRes.reason);
          } else {
            removeOverlay();
          }
        });
      });
      extraActions.push(openBtn);
    }

    const copyBtn = createActionButton(doc, "复制内容", light);
    copyBtn.addEventListener("click", () => {
      void copyTextSafe(first.rawValue, copyBtn);
    });
    extraActions.push(copyBtn);

    const bodyText =
      first.isUrlLike && !first.isSafeUrl
        ? `${first.rawValue}\n\n[安全提示] 已拦截不安全协议 (${first.blockedReason ?? "unsafe-url"})，禁止直接打开。`
        : first.rawValue;

    showResultPopover(x, y, "本地二维码识别结果", bodyText, extraActions);
  };

  const handleImageQuickSave = async (img: HTMLImageElement, x: number, y: number): Promise<void> => {
    if (!bridge) {
      showResultPopover(x, y, "快捷保存", "主进程桥接不可用。");
      return;
    }
    const extracted = await extractImagePngBytes(doc, img);
    if (isInactive()) {
      return;
    }
    if (!extracted.ok) {
      showResultPopover(x, y, "快捷保存", extracted.message);
      return;
    }
    const res = await bridge.quickSave({
      filename: deriveImageFilename(img),
      data: extracted.bytes,
      fallbackExt: ".png",
    });
    if (isInactive()) {
      return;
    }
    if (res.ok) {
      showResultPopover(x, y, "快捷保存成功", `已保存：${res.filename} (${res.sizeBytes} bytes)`);
    } else {
      showResultPopover(x, y, "快捷保存失败", res.message);
    }
  };

  const onSelectionTrigger = (event: MouseEvent | KeyboardEvent): void => {
    if (disposed || !config.enableTranslate || isInsideOverlay(event.target)) {
      return;
    }
    const sel = win.getSelection?.();
    const text = sel ? sel.toString().trim() : "";
    if (text.length === 0) {
      return;
    }
    let x = 24;
    let y = 24;
    if (event instanceof MouseEvent) {
      x = event.clientX + 10;
      y = event.clientY + 12;
    } else if (sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      x = rect.right + 8;
      y = rect.bottom + 8;
    }
    showSelectionTranslateButton(text, x, y);
  };

  const onContextMenu = (event: MouseEvent): void => {
    if (disposed || isInsideOverlay(event.target)) {
      return;
    }
    if (!config.enableQrDecode && !config.enableQuickSave) {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) {
      return;
    }
    const x = event.clientX + 10;
    const y = event.clientY + 10;
    removeOverlay();
    const light = prefersLightScheme(win);
    const pos = clampPosition(x, y, win.innerWidth || 1024, win.innerHeight || 768);
    const menu = doc.createElement("div");
    menu.setAttribute(ROOT_ATTR, "image-menu");
    applyPanelStyle(menu, pos.left, pos.top, light);
    menu.style.padding = "6px";

    if (config.enableQrDecode) {
      const qrBtn = createActionButton(doc, "本地识别二维码", light);
      qrBtn.style.marginTop = "0";
      qrBtn.addEventListener("click", () => {
        void handleImageQrDecode(target, x, y);
      });
      menu.appendChild(qrBtn);
    }

    if (config.enableQuickSave) {
      const saveBtn = createActionButton(doc, "快捷保存", light);
      saveBtn.style.marginTop = "0";
      saveBtn.style.marginRight = "0";
      saveBtn.addEventListener("click", () => {
        void handleImageQuickSave(target, x, y);
      });
      menu.appendChild(saveBtn);
    }

    doc.body.appendChild(menu);
    activeOverlay = menu;
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (!isInsideOverlay(event.target)) {
      removeOverlay();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      removeOverlay();
    }
  };

  const onScroll = (): void => {
    removeOverlay();
  };

  doc.addEventListener("mouseup", onSelectionTrigger);
  doc.addEventListener("keyup", onSelectionTrigger);
  doc.addEventListener("contextmenu", onContextMenu);
  doc.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("keydown", onKeyDown);
  win.addEventListener("scroll", onScroll, { passive: true });

  let offConfigUpdated: (() => void) | undefined;
  if (bridge) {
    void bridge
      .getConfig()
      .then((initial) => {
        if (!isInactive()) {
          config = initial;
        }
      })
      .catch(() => {
        // Ignore transient config read error.
      });
    offConfigUpdated = bridge.onConfigUpdated((next) => {
      if (!isInactive()) {
        config = next;
        if (!next.enableTranslate && activeOverlay?.getAttribute(ROOT_ATTR) === "selection") {
          removeOverlay();
        }
      }
    });
  }

  let onAbort: (() => void) | undefined;

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (onAbort && signal) {
      signal.removeEventListener("abort", onAbort);
      onAbort = undefined;
    }
    removeOverlay();
    doc.removeEventListener("mouseup", onSelectionTrigger);
    doc.removeEventListener("keyup", onSelectionTrigger);
    doc.removeEventListener("contextmenu", onContextMenu);
    doc.removeEventListener("mousedown", onMouseDown);
    doc.removeEventListener("keydown", onKeyDown);
    win.removeEventListener("scroll", onScroll);
    if (offConfigUpdated) {
      offConfigUpdated();
    }
  };

  if (signal) {
    onAbort = () => dispose();
    signal.addEventListener("abort", onAbort, { once: true });
  }

  return { dispose };
}

let activeRenderer: UtilitiesRendererHandle | undefined;

export function activate(
  toolkit?: RendererToolkitApi,
  options: RendererActivateOptions = {},
): () => void {
  if (options.signal?.aborted) {
    return () => {};
  }
  if (activeRenderer) {
    activeRenderer.dispose();
    activeRenderer = undefined;
  }
  const bridge = toolkit ? createBridgeFromToolkit(toolkit) : getGlobalBridge();
  const handle = mountUtilitiesRenderer({
    bridge,
    signal: options.signal,
  });
  activeRenderer = handle;
  return () => {
    handle.dispose();
    if (activeRenderer === handle) {
      activeRenderer = undefined;
    }
  };
}

export function deactivate(): void {
  const handle = activeRenderer;
  activeRenderer = undefined;
  if (handle) {
    handle.dispose();
  }
}

export default {
  activate,
  deactivate,
};
