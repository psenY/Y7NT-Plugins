/**
 * Safe window always-on-top toggle controller with per-window state tracking
 * and clean LIFO disposal.
 */

import type { EffectDisposer } from "@y7nt/sdk";

export interface PinnableWindow {
  readonly id: number;
  isDestroyed(): boolean;
  isAlwaysOnTop(): boolean;
  setAlwaysOnTop(flag: boolean): void;
}

export class WindowPinController {
  private readonly pinnedWindows = new Map<number, boolean>();

  isPinned(win: PinnableWindow | undefined): boolean {
    if (!win || win.isDestroyed()) {
      return false;
    }
    const tracked = this.pinnedWindows.get(win.id);
    if (tracked !== undefined) {
      return tracked;
    }
    return Boolean(win.isAlwaysOnTop());
  }

  setPinned(win: PinnableWindow | undefined, pinned: boolean): boolean {
    if (!win || win.isDestroyed()) {
      if (win) {
        this.pinnedWindows.delete(win.id);
      }
      return false;
    }
    win.setAlwaysOnTop(pinned);
    this.pinnedWindows.set(win.id, pinned);
    return pinned;
  }

  toggle(win: PinnableWindow | undefined): boolean {
    if (!win || win.isDestroyed()) {
      if (win) {
        this.pinnedWindows.delete(win.id);
      }
      return false;
    }
    const next = !win.isAlwaysOnTop();
    win.setAlwaysOnTop(next);
    this.pinnedWindows.set(win.id, next);
    return next;
  }

  removeWindow(windowId: number): boolean {
    return this.pinnedWindows.delete(windowId);
  }

  getTrackedCount(): number {
    return this.pinnedWindows.size;
  }

  getTrackedState(windowId: number): boolean | undefined {
    return this.pinnedWindows.get(windowId);
  }

  clear(lookup?: (windowId: number) => PinnableWindow | undefined): void {
    if (lookup) {
      for (const [windowId, wasPinned] of this.pinnedWindows.entries()) {
        if (!wasPinned) continue;
        const win = lookup(windowId);
        if (win && !win.isDestroyed()) {
          win.setAlwaysOnTop(false);
        }
      }
    }
    this.pinnedWindows.clear();
  }
}

export interface SetupWindowPinDeps {
  enabled: boolean;
  onWindowDestroyed: (handler: (windowId: number) => void) => EffectDisposer;
  resolveWindow?: (windowId: number) => PinnableWindow | undefined;
  controller?: WindowPinController;
  unpinOnDispose?: boolean;
}

export interface WindowPinHandle {
  readonly controller: WindowPinController;
  readonly dispose: EffectDisposer;
}

export function setupWindowPin(deps: SetupWindowPinDeps): WindowPinHandle {
  const controller = deps.controller ?? new WindowPinController();
  if (!deps.enabled) {
    return {
      controller,
      dispose: () => {},
    };
  }

  const offDestroyed = deps.onWindowDestroyed((windowId) => {
    controller.removeWindow(windowId);
  });

  const dispose: EffectDisposer = () => {
    void offDestroyed();
    controller.clear(deps.unpinOnDispose ? deps.resolveWindow : undefined);
  };

  return { controller, dispose };
}
