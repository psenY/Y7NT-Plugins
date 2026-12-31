/**
 * MIT License — Y7NT primary official OneBot v11 Bot protocol plugin entrypoint.
 */

import type { PluginContext } from "@y7nt/sdk";
import { ActionDispatcher } from "./actions.js";
import { EventEngine } from "./events.js";
import { parseSafeUin, PeerIdCache } from "./mapper.js";
import { TransportManager } from "./transports.js";
import type { OneBotConfig } from "./types.js";
import { normalizeConfig } from "./types.js";

export interface OneBotRuntime {
  cache: PeerIdCache;
  dispatcher: ActionDispatcher;
  events: EventEngine;
  transports: TransportManager;
}

let activeRuntime: OneBotRuntime | undefined;

export function activate(ctx: PluginContext<OneBotConfig>): void {
  const cache = new PeerIdCache();
  let currentConfig = normalizeConfig(ctx.config.get());

  const getSelfInfo = (): { userId: number; nickname: string; uid?: string } => {
    const acct = ctx.native.currentAccount;
    if (!acct) {
      return { userId: 0, nickname: "" };
    }
    const userId = parseSafeUin(acct.uin);
    if (acct.uid && userId > 0) {
      cache.set(userId, acct.uid);
    }
    return {
      userId,
      nickname: acct.nick ?? String(userId),
      uid: acct.uid,
    };
  };

  const dispatcher = new ActionDispatcher({
    ctx,
    cache,
    getConfig: () => currentConfig,
    getSelfInfo,
    version: ctx.manifest.version,
  });

  const events = new EventEngine({
    ctx,
    cache,
    getConfig: () => currentConfig,
    getSelfInfo,
  });

  const transports = new TransportManager({
    ctx,
    dispatcher,
    getConfig: () => currentConfig,
    getSelfInfo,
  });

  const unsubEvents = events.subscribe((ev) => {
    transports.broadcastEvent(ev);
  });

  events.start();
  transports.applyConfig();

  const unsubConfig = ctx.config.onChange((next) => {
    currentConfig = normalizeConfig(next);
    transports.applyConfig();
    events.restartHeartbeat();
  });

  activeRuntime = { cache, dispatcher, events, transports };

  ctx.effect(() => {
    unsubConfig();
    unsubEvents();
    transports.dispose(ctx.lifecycleReason ? { reason: ctx.lifecycleReason } : undefined);
    events.dispose();
    cache.clear();
    if (activeRuntime?.dispatcher === dispatcher) {
      activeRuntime = undefined;
    }
  });

  ctx.logger.info("OneBot v11 plugin activated", {
    actions: dispatcher.listActions().length,
    enableHttp: currentConfig.enableHttp,
    enableWs: currentConfig.enableWs,
    reverseWsCount: currentConfig.reverseWsUrls.length,
    webhookCount: currentConfig.webhookUrls.length,
  });
}

export function deactivate(ctx?: PluginContext<OneBotConfig>): void {
  if (!activeRuntime) return;
  const rt = activeRuntime;
  activeRuntime = undefined;
  rt.transports.dispose(ctx?.lifecycleReason ? { reason: ctx.lifecycleReason } : undefined);
  rt.events.dispose();
  rt.cache.clear();
}

export { ActionDispatcher } from "./actions.js";
export {
  escapeCqParam,
  escapeCqText,
  parseCqCode,
  stringifyCqCode,
  unescapeCqParam,
  unescapeCqText,
} from "./cqcode.js";
export {
  buildNoticeEvent,
  buildRequestEvent,
  EventDeduplicator,
  EventEngine,
} from "./events.js";
export {
  formatMessageOutput,
  normalizeMessageId,
  normalizeMessageInput,
  ntElementsToSegments,
  ntMessageToEvent,
  PeerIdCache,
  segmentsToNtElements,
} from "./mapper.js";
export {
  checkRequestAuth,
  computeWebhookSignature,
  TransportManager,
  verifyAccessToken,
} from "./transports.js";
