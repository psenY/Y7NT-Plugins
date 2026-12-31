/**
 * `y7nt-essentials` renderer entrypoint (browser-safe ES module).
 *
 * Strictly enforces:
 * - Zero Node / Electron imports.
 * - Zero `innerHTML` / raw HTML injection.
 * - Disabled sub-feature = 0 listeners, 0 observers, 0 `<style>` tags.
 * - LIFO cleanup on config updates and `deactivate()`.
 */

import type { EffectDisposer, RendererToolkitApi } from "@y7nt/sdk";
import {
  DEFAULT_ESSENTIALS_CONFIG,
  ESSENTIALS_IPC_CHANNELS,
  PLUGIN_ID,
  type EssentialsConfig,
  normalizeConfig,
} from "./config";
import { type DirectLinkOpenResult, extractDirectLink } from "./direct-link";
import { attachMarkdownObserver } from "./markdown";
import { setupDemoPrivacy, setupUiDeclutter } from "./ui-declutter";

interface PreloadBridgeGlobal {
  openDirectLink?(url: string): Promise<unknown>;
  getConfig?(): Promise<unknown>;
  onConfigUpdated?(handler: (next: EssentialsConfig) => void): () => void;
}

export interface RendererActivateOptions {
  signal?: AbortSignal;
}

export function createBridgeFromToolkit(toolkit: RendererToolkitApi): {
  openDirectLink(url: string): Promise<DirectLinkOpenResult>;
  toggleWindowPin(): Promise<boolean>;
  getWindowPinState(): Promise<boolean>;
  getConfig(): Promise<EssentialsConfig>;
  onConfigUpdated(handler: (next: EssentialsConfig) => void): () => void;
} {
  const invokeFn =
    typeof toolkit.invoke === "function"
      ? toolkit.invoke.bind(toolkit)
      : toolkit.ipc?.invoke?.bind(toolkit.ipc);
  const onFn =
    typeof toolkit.on === "function"
      ? toolkit.on.bind(toolkit)
      : toolkit.ipc?.on?.bind(toolkit.ipc);

  return Object.freeze({
    async openDirectLink(url: string): Promise<DirectLinkOpenResult> {
      const safeTarget = extractDirectLink(url);
      if (!safeTarget) {
        return { ok: false, reason: "blocked-unsafe-url" };
      }
      if (!invokeFn) {
        return { ok: false, reason: "ipc-unavailable" };
      }
      const res = await invokeFn(ESSENTIALS_IPC_CHANNELS.OPEN_EXTERNAL, safeTarget);
      if (res && typeof res === "object" && "ok" in res) {
        return res as DirectLinkOpenResult;
      }
      return { ok: true, url: safeTarget };
    },
    async toggleWindowPin(): Promise<boolean> {
      if (!invokeFn) return false;
      return Boolean(await invokeFn(ESSENTIALS_IPC_CHANNELS.TOGGLE_PIN));
    },
    async getWindowPinState(): Promise<boolean> {
      if (!invokeFn) return false;
      return Boolean(await invokeFn(ESSENTIALS_IPC_CHANNELS.GET_PIN_STATE));
    },
    async getConfig(): Promise<EssentialsConfig> {
      if (!invokeFn) return { ...DEFAULT_ESSENTIALS_CONFIG };
      const res = await invokeFn(ESSENTIALS_IPC_CHANNELS.GET_CONFIG);
      return normalizeConfig(
        res && typeof res === "object" ? (res as Partial<Record<string, unknown>>) : null,
      );
    },
    onConfigUpdated(handler: (next: EssentialsConfig) => void): () => void {
      if (!onFn) return () => {};
      return onFn(ESSENTIALS_IPC_CHANNELS.CONFIG_UPDATED, (payload) => {
        handler(
          normalizeConfig(
            payload && typeof payload === "object"
              ? (payload as Partial<Record<string, unknown>>)
              : null,
          ),
        );
      });
    },
  });
}

const DEFAULT_MESSAGE_CONTAINER_SELECTORS: readonly string[] = Object.freeze([
  ".ml-area .ml-list",
  ".chat-msg-area",
  "[data-y7nt-message-container]",
]);

function resolveMessageContainer(doc: Document): Element | null {
  for (const selector of DEFAULT_MESSAGE_CONTAINER_SELECTORS) {
    const found = doc.querySelector(selector);
    if (found) {
      return found;
    }
  }
  return null;
}

function isQqRedirectHref(href: string): string | null {
  try {
    const parsed = new URL(href);
    const host = parsed.hostname.toLowerCase();
    if (host !== "c.pc.qq.com" && host !== "c.gj.qq.com") {
      return null;
    }
    return extractDirectLink(href);
  } catch {
    return null;
  }
}

function findClosestAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  let node = target as (Node & { tagName?: string; parentNode?: Node | null }) | null;
  let hops = 0;
  while (node && hops < 8) {
    if (typeof node.tagName === "string" && node.tagName.toLowerCase() === "a") {
      return node as HTMLAnchorElement;
    }
    node = node.parentNode as (Node & { tagName?: string; parentNode?: Node | null }) | null;
    hops++;
  }
  return null;
}

export interface MountRendererOptions {
  document?: Document;
  config?: EssentialsConfig;
  messageContainer?: Element | null;
  openDirectLink?: (url: string) => Promise<unknown> | void;
  copyText?: (text: string) => Promise<void> | void;
  MutationObserverCtor?: typeof MutationObserver;
  subscribeConfig?: (handler: (next: EssentialsConfig) => void) => () => void;
}

export interface EssentialsRendererHandle {
  updateConfig(next: Partial<Record<string, unknown>>): void;
  getConfig(): EssentialsConfig;
  dispose(): void;
}

function runLifoSync(disposers: EffectDisposer[]): void {
  const snapshot = disposers.splice(0, disposers.length);
  for (let i = snapshot.length - 1; i >= 0; i--) {
    const dispose = snapshot[i];
    if (dispose) {
      void dispose();
    }
  }
}

export function mountEssentialsRenderer(
  options: MountRendererOptions = {},
): EssentialsRendererHandle {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  let currentConfig: EssentialsConfig = normalizeConfig(
    options.config ?? DEFAULT_ESSENTIALS_CONFIG,
  );
  const featureDisposers: EffectDisposer[] = [];
  let disposed = false;

  const applyFeatures = (config: EssentialsConfig): void => {
    if (disposed || !doc) {
      return;
    }

    // 1. Delegated click handler for QQ redirect links (0 listeners when disabled)
    if (config.directLink && options.openDirectLink) {
      const openFn = options.openDirectLink;
      const onClick = (event: Event): void => {
        const anchor = findClosestAnchor(event.target);
        if (!anchor) {
          return;
        }
        const href = anchor.getAttribute("href");
        if (!href) {
          return;
        }
        const directTarget = isQqRedirectHref(href);
        if (!directTarget) {
          return;
        }
        event.preventDefault();
        void openFn(directTarget);
      };
      doc.addEventListener("click", onClick);
      featureDisposers.push(() => {
        doc.removeEventListener("click", onClick);
      });
    }

    // 2. Markdown renderer MutationObserver ONLY on message container
    //    If the container isn't mounted yet (e.g. login -> main SPA transition),
    //    use a bounded lazy observer and disconnect it immediately once attached.
    if (config.markdownRender) {
      const mountMarkdownOn = (target: Element): void => {
        featureDisposers.push(
          attachMarkdownObserver({
            enabled: true,
            document: doc,
            messageContainer: target,
            copyText: options.copyText,
            MutationObserverCtor: options.MutationObserverCtor,
          }),
        );
      };

      const container =
        options.messageContainer !== undefined
          ? options.messageContainer
          : resolveMessageContainer(doc);
      if (container) {
        mountMarkdownOn(container);
      } else if (options.messageContainer === undefined) {
        const ObserverCtor =
          options.MutationObserverCtor ??
          (typeof MutationObserver === "function" ? MutationObserver : undefined);
        const observeRoot = doc.body ?? doc.documentElement;
        if (ObserverCtor && observeRoot) {
          let lazyDisposed = false;
          let attached = false;
          let mutationCount = 0;
          const MAX_LAZY_MUTATIONS = 500;
          let lazyObserver: MutationObserver | undefined;
          const stopLazyObserver = (): void => {
            if (lazyObserver) {
              lazyObserver.disconnect();
              lazyObserver = undefined;
            }
          };
          lazyObserver = new ObserverCtor(() => {
            if (lazyDisposed || disposed || attached) {
              stopLazyObserver();
              return;
            }
            mutationCount++;
            const found = resolveMessageContainer(doc);
            if (found) {
              attached = true;
              stopLazyObserver();
              mountMarkdownOn(found);
              return;
            }
            if (mutationCount >= MAX_LAZY_MUTATIONS) {
              stopLazyObserver();
            }
          });
          lazyObserver.observe(observeRoot, { childList: true, subtree: true });
          featureDisposers.push(() => {
            lazyDisposed = true;
            stopLazyObserver();
          });
        }
      }
    }

    // 3. Optional sidebar declutter CSS (0 style tags when disabled)
    if (config.uiDeclutter) {
      featureDisposers.push(setupUiDeclutter(doc, true));
    }

    // 4. Demo Privacy blur mode + Ctrl+Shift+P toggle (0 listeners/styles when disabled)
    if (config.demoPrivacyMode) {
      const privacyHandle = setupDemoPrivacy(doc, true);
      featureDisposers.push(privacyHandle.dispose);
    }
  };

  applyFeatures(currentConfig);

  const unsubscribeConfig = options.subscribeConfig?.((next) => {
    if (disposed) {
      return;
    }
    currentConfig = normalizeConfig(next);
    runLifoSync(featureDisposers);
    applyFeatures(currentConfig);
  });

  return {
    getConfig(): EssentialsConfig {
      return { ...currentConfig };
    },
    updateConfig(next: Partial<Record<string, unknown>>): void {
      if (disposed) {
        return;
      }
      currentConfig = normalizeConfig(next);
      runLifoSync(featureDisposers);
      applyFeatures(currentConfig);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubscribeConfig?.();
      runLifoSync(featureDisposers);
    },
  };
}

let activeRenderer: EssentialsRendererHandle | undefined;
let activeAbortCleanup: (() => void) | undefined;

function getGlobalBridge(): PreloadBridgeGlobal | undefined {
  if (typeof globalThis === "undefined") {
    return undefined;
  }
  const maybe = (globalThis as { y7ntEssentials?: unknown }).y7ntEssentials;
  if (maybe && typeof maybe === "object") {
    return maybe as PreloadBridgeGlobal;
  }
  return undefined;
}

export async function activate(
  toolkit?: RendererToolkitApi,
  options: RendererActivateOptions = {},
): Promise<void> {
  if (options.signal?.aborted) {
    return;
  }
  deactivate();

  const toolkitBridge = toolkit ? createBridgeFromToolkit(toolkit) : undefined;
  const bridge = toolkitBridge ?? getGlobalBridge();

  let rawConfig: unknown = DEFAULT_ESSENTIALS_CONFIG;
  if (toolkitBridge) {
    rawConfig = await toolkitBridge.getConfig().catch(() => DEFAULT_ESSENTIALS_CONFIG);
  } else if (toolkit?.getConfig) {
    rawConfig = await toolkit.getConfig<EssentialsConfig>().catch(() => DEFAULT_ESSENTIALS_CONFIG);
  } else if (bridge?.getConfig) {
    rawConfig = await bridge.getConfig().catch(() => DEFAULT_ESSENTIALS_CONFIG);
  }

  if (options.signal?.aborted) {
    return;
  }

  const handle = mountEssentialsRenderer({
    config: normalizeConfig(
      rawConfig && typeof rawConfig === "object"
        ? (rawConfig as Partial<Record<string, unknown>>)
        : null,
    ),
    openDirectLink: bridge?.openDirectLink
      ? (url) => bridge.openDirectLink?.(url)
      : undefined,
    subscribeConfig: bridge?.onConfigUpdated
      ? (handler) => bridge.onConfigUpdated!(handler)
      : undefined,
  });

  if (options.signal?.aborted) {
    handle.dispose();
    return;
  }

  activeRenderer = handle;

  if (options.signal) {
    const onAbort = (): void => {
      if (activeRenderer === handle) {
        deactivate();
      }
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    activeAbortCleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
    };
  }
}

export function deactivate(): void {
  const offAbort = activeAbortCleanup;
  activeAbortCleanup = undefined;
  offAbort?.();

  const handle = activeRenderer;
  activeRenderer = undefined;
  handle?.dispose();

  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    const tagged = document.querySelectorAll(`style[data-y7nt-plugin="${PLUGIN_ID}"]`);
    for (let i = 0; i < tagged.length; i++) {
      const node = tagged[i];
      if (node && node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }
  }
}

export default {
  activate,
  deactivate,
};
