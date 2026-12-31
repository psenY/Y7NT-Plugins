/**
 * Pure CSS rules for optional sidebar declutter and Demo Privacy blur mode
 * (`Ctrl+Shift+P` / `Cmd+Shift+P` toggle blurring avatars and nicknames).
 *
 * Strictly zero polling, zero timers, zero observers.
 * When disabled, injects 0 `<style>` tags and attaches 0 event listeners.
 */

import type { EffectDisposer } from "@y7nt/sdk";

export const DECLUTTER_STYLE_ID = "y7nt-essentials-declutter-css";
export const DEMO_PRIVACY_STYLE_ID = "y7nt-essentials-demo-privacy-css";
export const DEMO_PRIVACY_ACTIVE_ATTR = "data-y7nt-demo-privacy";

export function buildDeclutterCss(): string {
  return [
    "/* Y7NT Essentials: Optional Sidebar Declutter */",
    ".sidebar .sidebar-badge-promo,",
    ".sidebar [data-testid='promo-banner'],",
    ".sidebar [aria-label='小游戏'],",
    ".sidebar [aria-label='空间动态'],",
    ".sidebar .red-dot-promo,",
    ".chat-panel .ad-banner,",
    ".chat-panel .mini-program-float {",
    "  display: none !important;",
    "}",
  ].join("\n");
}

export function buildDemoPrivacyCss(): string {
  return [
    "/* Y7NT Essentials: Demo Privacy Blur Mode (Ctrl+Shift+P) */",
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .avatar,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .user-avatar,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .buddy-avatar,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] [data-y7nt-privacy="avatar"] {`,
    "  filter: blur(8px) !important;",
    "  user-select: none !important;",
    "}",
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .nick,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .user-name,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .buddy-name,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] .group-name,`,
    `[${DEMO_PRIVACY_ACTIVE_ATTR}="on"] [data-y7nt-privacy="name"] {`,
    "  filter: blur(6px) !important;",
    "  user-select: none !important;",
    "}",
  ].join("\n");
}

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault?: () => void;
}

export function isDemoPrivacyHotkey(ev: KeyEventLike): boolean {
  if (ev.altKey || !ev.shiftKey) {
    return false;
  }
  const hasPrimaryModifier = ev.ctrlKey || ev.metaKey;
  if (!hasPrimaryModifier) {
    return false;
  }
  return ev.key.toLowerCase() === "p";
}

function injectStyleElement(doc: Document, id: string, css: string): Element | null {
  const existing = doc.getElementById(id);
  if (existing) {
    existing.setAttribute("data-y7nt-plugin", "y7nt-essentials");
    existing.textContent = css;
    return existing;
  }
  if (!doc.head) {
    return null;
  }
  const el = doc.createElement("style");
  el.setAttribute("id", id);
  el.setAttribute("data-y7nt-plugin", "y7nt-essentials");
  el.textContent = css;
  doc.head.appendChild(el);
  return el;
}

export function setupUiDeclutter(doc: Document | undefined, enabled: boolean): EffectDisposer {
  if (!enabled || !doc) {
    return () => {};
  }
  const styleEl = injectStyleElement(doc, DECLUTTER_STYLE_ID, buildDeclutterCss());
  return () => {
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
  };
}

export interface DemoPrivacyHandle {
  readonly dispose: EffectDisposer;
  setActive(active: boolean): void;
  toggle(): boolean;
  isActive(): boolean;
}

export function setupDemoPrivacy(
  doc: Document | undefined,
  enabled: boolean,
): DemoPrivacyHandle {
  if (!enabled || !doc) {
    return {
      dispose: () => {},
      setActive: () => {},
      toggle: () => false,
      isActive: () => false,
    };
  }

  let active = true;
  const root = doc.documentElement;
  const styleEl = injectStyleElement(doc, DEMO_PRIVACY_STYLE_ID, buildDemoPrivacyCss());

  const applyState = (): void => {
    if (!root) {
      return;
    }
    if (active) {
      root.setAttribute(DEMO_PRIVACY_ACTIVE_ATTR, "on");
    } else {
      root.removeAttribute(DEMO_PRIVACY_ACTIVE_ATTR);
    }
  };

  applyState();

  const onKeyDown = (event: Event): void => {
    const keyEvent = event as KeyboardEvent;
    if (isDemoPrivacyHotkey(keyEvent)) {
      keyEvent.preventDefault();
      active = !active;
      applyState();
    }
  };

  doc.addEventListener("keydown", onKeyDown);

  return {
    setActive(next: boolean): void {
      active = next;
      applyState();
    },
    toggle(): boolean {
      active = !active;
      applyState();
      return active;
    },
    isActive(): boolean {
      return active;
    },
    dispose(): void {
      doc.removeEventListener("keydown", onKeyDown);
      if (root) {
        root.removeAttribute(DEMO_PRIVACY_ACTIVE_ATTR);
      }
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    },
  };
}
