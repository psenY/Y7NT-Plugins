/**
 * MIT License — OneBot v11 multi-transport layer (clean-room).
 *
 * Transports:
 * 1. HTTP API (`GET/POST /onebot/v11/:action`, `POST /onebot/v11`)
 * 2. Forward WebSocket (`/ws` via `ctx.router.ws`) with slow-consumer guard
 * 3. Reverse WebSocket client (`reverseWsUrls`) using Node 22 built-in `WebSocket`
 * 4. HTTP POST Webhook (`webhookUrls`) with HMAC-SHA1 `X-Signature: sha1=<hex>`
 *
 * Security & Reliability:
 * - Access token verified with SHA-256 + `crypto.timingSafeEqual`
 * - Zero repeating interval timers (all retries/backoff use unref'd `setTimeout`)
 * - Always calls `resp.body?.cancel()` on webhook responses
 * - Bounded concurrency & clean AbortController teardown
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type {
  EffectDisposer,
  PluginContext,
  PluginLifecycleReason,
  RouterRequest,
  RouterResponse,
  WsConnection,
} from "@y7nt/sdk";
import type { ActionDispatcher } from "./actions.js";
import type {
  OneBotConfig,
  OneBotEvent,
  OneBotLifecycleMetaEvent,
} from "./types.js";
import { failResponse, isRecord } from "./types.js";

const SLOW_CONSUMER_BUFFER_LIMIT = 4 * 1024 * 1024; // 4 MiB
const REVERSE_WS_BASE_DELAY_MS = 1_000;
const REVERSE_WS_MAX_DELAY_MS = 30_000;
const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_MAX_CONCURRENCY = 8;
const WEBHOOK_MAX_RETRIES = 3;
const WEBHOOK_BASE_RETRY_MS = 500;
const WEBHOOK_MAX_QUEUE = 256;

const WS_OPEN = 1;

/**
 * Constant-time access token comparison via SHA-256 digests so variable-length
 * tokens never throw RangeError or leak length through timing.
 */
export function verifyAccessToken(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * Computes OneBot v11 HMAC-SHA1 webhook signature (`sha1=<hex>`).
 */
export function computeWebhookSignature(body: string | Uint8Array, secret: string): string {
  const digest = createHmac("sha1", secret).update(body).digest("hex");
  return `sha1=${digest}`;
}

export function extractTokenFromHeadersAndQuery(
  headers: Record<string, string | string[] | undefined>,
  query: Record<string, string | string[]>,
): string | undefined {
  const authHeader = readHeader(headers, "authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1]) {
      return match[1].trim();
    }
    return authHeader.trim();
  }
  const queryToken = readQueryParam(query, "access_token");
  if (queryToken !== undefined && queryToken.length > 0) {
    return queryToken;
  }
  const headerToken = readHeader(headers, "access_token");
  if (headerToken !== undefined && headerToken.length > 0) {
    return headerToken.trim();
  }
  return undefined;
}

export function checkRequestAuth(
  headers: Record<string, string | string[] | undefined>,
  query: Record<string, string | string[]>,
  expectedToken: string,
): "ok" | "missing" | "invalid" {
  if (!expectedToken) return "ok";
  const provided = extractTokenFromHeadersAndQuery(headers, query);
  if (!provided) return "missing";
  return verifyAccessToken(provided, expectedToken) ? "ok" : "invalid";
}

/** Structural interface for Node 22 built-in WebSocket (with optional undici headers init). */
interface BuiltinWebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

interface BuiltinWebSocketCtor {
  new (url: string, protocolsOrOptions?: string | string[] | { headers?: Record<string, string> }): BuiltinWebSocketLike;
}

export interface TransportManagerOptions {
  ctx: PluginContext<OneBotConfig>;
  dispatcher: ActionDispatcher;
  getConfig: () => OneBotConfig;
  getSelfInfo: () => { userId: number; nickname: string };
  fetchImpl?: typeof fetch;
  webSocketCtor?: BuiltinWebSocketCtor | null;
  reverseWsBaseDelayMs?: number;
  reverseWsMaxDelayMs?: number;
  webhookTimeoutMs?: number;
  webhookMaxRetries?: number;
  webhookBaseRetryMs?: number;
  slowConsumerLimitBytes?: number;
}

export class TransportManager {
  private readonly opts: TransportManagerOptions;
  private readonly httpDisposers: EffectDisposer[] = [];
  private readonly wsDisposers: EffectDisposer[] = [];
  private readonly forwardClients = new Set<WsConnection>();
  private readonly forwardClientDisposers = new Map<WsConnection, EffectDisposer[]>();
  private readonly reverseClients = new Map<string, ReverseWsClient>();
  private readonly webhookDispatcher: WebhookDispatcher;
  private emptyTokenWarned = false;
  private disposed = false;

  constructor(opts: TransportManagerOptions) {
    this.opts = opts;
    this.webhookDispatcher = new WebhookDispatcher({
      ctx: opts.ctx,
      getConfig: opts.getConfig,
      getSelfId: () => opts.getSelfInfo().userId,
      fetchImpl: opts.fetchImpl ?? globalThis.fetch,
      timeoutMs: opts.webhookTimeoutMs ?? WEBHOOK_TIMEOUT_MS,
      maxRetries: opts.webhookMaxRetries ?? WEBHOOK_MAX_RETRIES,
      baseRetryMs: opts.webhookBaseRetryMs ?? WEBHOOK_BASE_RETRY_MS,
    });
  }

  applyConfig(): void {
    if (this.disposed) return;
    const cfg = this.opts.getConfig();

    if (!cfg.accessToken && !this.emptyTokenWarned && (cfg.enableHttp || cfg.enableWs)) {
      this.emptyTokenWarned = true;
      this.opts.ctx.logger.warn(
        "OneBot v11 accessToken is empty; HTTP/WS endpoints accept unauthenticated loopback requests. Configure accessToken before exposing beyond 127.0.0.1.",
      );
    }

    // HTTP API
    if (cfg.enableHttp && this.httpDisposers.length === 0) {
      this.registerHttpRoutes();
    } else if (!cfg.enableHttp && this.httpDisposers.length > 0) {
      this.disposeList(this.httpDisposers);
    }

    // Forward WS
    if (cfg.enableWs && this.wsDisposers.length === 0) {
      this.registerForwardWsRoute();
    } else if (!cfg.enableWs && this.wsDisposers.length > 0) {
      this.closeForwardClients(1001, "ws transport disabled");
      this.disposeList(this.wsDisposers);
    }

    // Reverse WS URLs reconciliation
    this.reconcileReverseWs(cfg.reverseWsUrls);
  }

  broadcastEvent(event: OneBotEvent): void {
    if (this.disposed) return;
    const payload = JSON.stringify(event);
    const limit = this.opts.slowConsumerLimitBytes ?? SLOW_CONSUMER_BUFFER_LIMIT;

    // 1. Forward WS clients with slow-consumer bufferedAmount guard
    for (const conn of this.forwardClients) {
      if (conn.readyState !== undefined && conn.readyState !== WS_OPEN) {
        this.forwardClients.delete(conn);
        continue;
      }
      if (conn.bufferedAmount !== undefined && conn.bufferedAmount > limit) {
        this.opts.ctx.logger.warn("Skipping OneBot WS event for slow consumer", {
          connId: conn.id,
          bufferedAmount: conn.bufferedAmount,
          limit,
        });
        continue;
      }
      try {
        conn.send(payload);
      } catch (err) {
        this.opts.ctx.logger.warn("Failed sending event to forward WS client", {
          connId: conn.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 2. Reverse WS clients
    for (const client of this.reverseClients.values()) {
      client.sendEvent(payload);
    }

    // 3. HTTP Webhooks
    const webhooks = this.opts.getConfig().webhookUrls;
    if (webhooks.length > 0) {
      this.webhookDispatcher.enqueue(webhooks, payload);
    }
  }

  getForwardClientCount(): number {
    return this.forwardClients.size;
  }

  getReverseClientCount(): number {
    return this.reverseClients.size;
  }

  dispose(options?: { reason?: PluginLifecycleReason }): void {
    this.disposed = true;
    const effectiveReason = options?.reason ?? this.opts.ctx.lifecycleReason;
    const isReload = effectiveReason === "reload";
    this.closeForwardClients(
      isReload ? 1012 : 1001,
      isReload ? "Service Restart" : "plugin deactivated",
    );
    this.disposeList(this.httpDisposers);
    this.disposeList(this.wsDisposers);
    for (const client of this.reverseClients.values()) {
      client.dispose(isReload ? { code: 1012, reason: "Service Restart" } : undefined);
    }
    this.reverseClients.clear();
    this.webhookDispatcher.dispose();
  }

  private registerHttpRoutes(): void {
    const { router } = this.opts.ctx;
    const routeOpts = { auth: false };

    const handleActionRoute = async (req: RouterRequest, res: RouterResponse): Promise<void> => {
      const auth = checkRequestAuth(req.headers, req.query, this.opts.getConfig().accessToken);
      if (auth === "missing") {
        res.status(401).json(failResponse(1400, "missing access token"));
        return;
      }
      if (auth === "invalid") {
        res.status(403).json(failResponse(1400, "invalid access token"));
        return;
      }

      const action = req.params.action ?? "";
      const params = extractHttpParams(req);
      const echo = isRecord(req.body) ? req.body.echo : undefined;
      const result = await this.opts.dispatcher.dispatch(action, params, echo);
      res.status(200).json(result);
    };

    const handleRootPost = async (req: RouterRequest, res: RouterResponse): Promise<void> => {
      const auth = checkRequestAuth(req.headers, req.query, this.opts.getConfig().accessToken);
      if (auth === "missing") {
        res.status(401).json(failResponse(1400, "missing access token"));
        return;
      }
      if (auth === "invalid") {
        res.status(403).json(failResponse(1400, "invalid access token"));
        return;
      }

      if (!isRecord(req.body) || typeof req.body.action !== "string") {
        // Return HTTP 400 for malformed root POST bodies missing required `action`.
        res.status(400).json(failResponse(1400, "missing action in request body"));
        return;
      }
      const params = isRecord(req.body.params) ? req.body.params : {};
      const result = await this.opts.dispatcher.dispatch(req.body.action, params, req.body.echo);
      res.status(200).json(result);
    };

    this.httpDisposers.push(router.post("/onebot/v11/:action", handleActionRoute, routeOpts));
    this.httpDisposers.push(router.get("/onebot/v11/:action", handleActionRoute, routeOpts));
    this.httpDisposers.push(router.post("/onebot/v11", handleRootPost, routeOpts));
  }

  private registerForwardWsRoute(): void {
    const { router } = this.opts.ctx;
    this.wsDisposers.push(
      router.ws(
        "/ws",
        (conn) => {
          const auth = checkRequestAuth(
            conn.headers,
            conn.query,
            this.opts.getConfig().accessToken,
          );
          if (auth === "missing") {
            conn.close(4001, "missing access token");
            return;
          }
          if (auth === "invalid") {
            conn.close(4003, "invalid access token");
            return;
          }

          this.forwardClients.add(conn);
          const unsubMsg = conn.onMessage((data) => {
            void this.handleIncomingWsMessage(data, (reply) => {
              try {
                conn.send(reply);
              } catch {
                // Ignore closed socket send errors.
              }
            });
          });
          const unsubErr = conn.onError((err) => {
            this.opts.ctx.logger.warn("OneBot forward WS error", {
              connId: conn.id,
              error: err.message,
            });
          });
          const cleanupClient = (): void => {
            this.forwardClients.delete(conn);
            const disposers = this.forwardClientDisposers.get(conn);
            if (!disposers) return;
            this.forwardClientDisposers.delete(conn);
            this.disposeList(disposers);
          };
          const unsubClose = conn.onClose(() => {
            cleanupClient();
          });
          this.forwardClientDisposers.set(conn, [unsubMsg, unsubErr, unsubClose]);

          // Send lifecycle/connect meta event on connection open
          const lifecycle: OneBotLifecycleMetaEvent = {
            time: Math.floor(Date.now() / 1000),
            self_id: this.opts.getSelfInfo().userId,
            post_type: "meta_event",
            meta_event_type: "lifecycle",
            sub_type: "connect",
          };
          try {
            conn.send(JSON.stringify(lifecycle));
          } catch {
            // Connection may already be closing.
          }
        },
        { auth: false },
      ),
    );
  }

  private async handleIncomingWsMessage(
    raw: string | Uint8Array,
    reply: (payload: string) => void,
  ): Promise<void> {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      reply(JSON.stringify(failResponse(1400, "invalid json payload")));
      return;
    }

    if (!isRecord(parsed) || typeof parsed.action !== "string") {
      const echo = isRecord(parsed) ? parsed.echo : undefined;
      reply(JSON.stringify(failResponse(1400, "missing action field", echo)));
      return;
    }

    const params = isRecord(parsed.params) ? parsed.params : {};
    const resp = await this.opts.dispatcher.dispatch(parsed.action, params, parsed.echo);
    reply(JSON.stringify(resp));
  }

  private reconcileReverseWs(urls: readonly string[]): void {
    const desired = new Set(urls);
    for (const [url, client] of this.reverseClients) {
      if (!desired.has(url)) {
        client.dispose();
        this.reverseClients.delete(url);
      }
    }

    if (desired.size === 0) return;

    const ctor =
      this.opts.webSocketCtor === undefined
        ? resolveBuiltinWebSocket()
        : this.opts.webSocketCtor;

    if (!ctor) {
      this.opts.ctx.logger.warn(
        "Built-in WebSocket is unavailable in this runtime; reverseWsUrls disabled",
      );
      return;
    }

    for (const url of desired) {
      if (this.reverseClients.has(url)) continue;
      const client = new ReverseWsClient({
        url,
        ctor,
        ctx: this.opts.ctx,
        getConfig: this.opts.getConfig,
        getSelfId: () => this.opts.getSelfInfo().userId,
        onMessage: (raw, reply) => this.handleIncomingWsMessage(raw, reply),
        baseDelayMs: this.opts.reverseWsBaseDelayMs ?? REVERSE_WS_BASE_DELAY_MS,
        maxDelayMs: this.opts.reverseWsMaxDelayMs ?? REVERSE_WS_MAX_DELAY_MS,
        slowConsumerLimitBytes: this.opts.slowConsumerLimitBytes ?? SLOW_CONSUMER_BUFFER_LIMIT,
      });
      this.reverseClients.set(url, client);
      client.start();
    }
  }

  private closeForwardClients(code: number, reason: string): void {
    for (const conn of [...this.forwardClients]) {
      const disposers = this.forwardClientDisposers.get(conn);
      if (disposers) {
        this.forwardClientDisposers.delete(conn);
        this.disposeList(disposers);
      }
      try {
        conn.close(code, reason);
      } catch {
        // Ignore close errors during teardown.
      }
    }
    this.forwardClients.clear();
    for (const [conn, disposers] of this.forwardClientDisposers) {
      this.disposeList(disposers);
      this.forwardClientDisposers.delete(conn);
    }
  }

  private disposeList(list: EffectDisposer[]): void {
    while (list.length > 0) {
      const dispose = list.pop();
      if (!dispose) continue;
      try {
        void dispose();
      } catch {
        // Ignore disposer errors.
      }
    }
  }
}

interface ReverseWsClientOptions {
  url: string;
  ctor: BuiltinWebSocketCtor;
  ctx: PluginContext<OneBotConfig>;
  getConfig: () => OneBotConfig;
  getSelfId: () => number;
  onMessage: (raw: string | Uint8Array, reply: (payload: string) => void) => Promise<void>;
  baseDelayMs: number;
  maxDelayMs: number;
  slowConsumerLimitBytes: number;
}

class ReverseWsClient {
  private readonly opts: ReverseWsClientOptions;
  private socket: BuiltinWebSocketLike | undefined;
  private socketListeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private disposed = false;

  constructor(opts: ReverseWsClientOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.disposed) return;
    this.connect();
  }

  sendEvent(payload: string): void {
    if (this.disposed || !this.socket || this.socket.readyState !== WS_OPEN) {
      return;
    }
    const buffered = this.socket.bufferedAmount;
    if (typeof buffered === "number" && buffered > this.opts.slowConsumerLimitBytes) {
      this.opts.ctx.logger.warn("Skipping OneBot reverse WS event for slow consumer", {
        url: this.opts.url,
        bufferedAmount: buffered,
        limit: this.opts.slowConsumerLimitBytes,
      });
      return;
    }
    try {
      this.socket.send(payload);
    } catch {
      // Ignore send failure; close handler will schedule reconnect.
    }
  }

  private detachSocketListeners(ws: BuiltinWebSocketLike): void {
    for (const { type, listener } of this.socketListeners) {
      try {
        ws.removeEventListener(type, listener);
      } catch {
        // Ignore removeEventListener errors during teardown.
      }
    }
    this.socketListeners = [];
  }

  dispose(options?: { code?: number; reason?: string }): void {
    this.disposed = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const sock = this.socket;
    this.socket = undefined;
    if (sock) {
      this.detachSocketListeners(sock);
      try {
        sock.close(options?.code ?? 1000, options?.reason ?? "plugin teardown");
      } catch {
        // Ignore close errors.
      }
    }
  }

  private connect(): void {
    if (this.disposed) return;
    const token = this.opts.getConfig().accessToken;
    const headers: Record<string, string> = {
      "X-Self-ID": String(this.opts.getSelfId()),
      "X-Client-Role": "Universal",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let ws: BuiltinWebSocketLike;
    try {
      ws = new this.opts.ctor(this.opts.url, { headers });
    } catch {
      // Fallback for strict WHATWG WebSocket implementations rejecting options object.
      try {
        ws = new this.opts.ctor(this.opts.url);
      } catch (err) {
        this.opts.ctx.logger.warn("Reverse WS connect threw", {
          url: this.opts.url,
          error: err instanceof Error ? err.message : String(err),
        });
        this.scheduleReconnect();
        return;
      }
    }

    this.socket = ws;

    const onOpen = (): void => {
      if (this.disposed || this.socket !== ws) return;
      this.attempt = 0;
      const lifecycle: OneBotLifecycleMetaEvent = {
        time: Math.floor(Date.now() / 1000),
        self_id: this.opts.getSelfId(),
        post_type: "meta_event",
        meta_event_type: "lifecycle",
        sub_type: "connect",
      };
      this.sendEvent(JSON.stringify(lifecycle));
    };

    const onMessage = (event: unknown): void => {
      if (this.disposed || this.socket !== ws) return;
      const data = extractMessageEventData(event);
      if (data === undefined) return;
      void this.opts.onMessage(data, (reply) => {
        if (this.socket === ws && ws.readyState === WS_OPEN) {
          try {
            ws.send(reply);
          } catch {
            // Ignore closed socket send error.
          }
        }
      });
    };

    const onError = (): void => {
      // Error is typically followed by close; reconnect is handled there.
    };

    const onClose = (): void => {
      if (this.socket === ws) {
        this.detachSocketListeners(ws);
        this.socket = undefined;
      }
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    };

    this.socketListeners = [
      { type: "open", listener: onOpen },
      { type: "message", listener: onMessage },
      { type: "error", listener: onError },
      { type: "close", listener: onClose },
    ];
    for (const { type, listener } of this.socketListeners) {
      ws.addEventListener(type, listener);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined) return;
    const exp = Math.min(this.opts.baseDelayMs * Math.pow(2, this.attempt), this.opts.maxDelayMs);
    this.attempt = Math.min(this.attempt + 1, 16);
    const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exp * 0.25)));
    const delay = exp + jitter;
    const timer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.disposed) {
        this.connect();
      }
    }, delay);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.reconnectTimer = timer;
  }
}

interface WebhookDispatcherOptions {
  ctx: PluginContext<OneBotConfig>;
  getConfig: () => OneBotConfig;
  getSelfId: () => number;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  maxRetries: number;
  baseRetryMs: number;
}

interface WebhookJob {
  url: string;
  body: string;
  attempt: number;
}

class WebhookDispatcher {
  private readonly opts: WebhookDispatcherOptions;
  private readonly queue: WebhookJob[] = [];
  private readonly activeControllers = new Set<AbortController>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private activeCount = 0;
  private disposed = false;

  constructor(opts: WebhookDispatcherOptions) {
    this.opts = opts;
  }

  enqueue(urls: readonly string[], body: string): void {
    if (this.disposed) return;
    for (const url of urls) {
      if (this.queue.length >= WEBHOOK_MAX_QUEUE) {
        this.queue.shift();
        this.opts.ctx.logger.warn("Webhook queue full; dropping oldest event", { url });
      }
      this.queue.push({ url, body, attempt: 0 });
    }
    this.pump();
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
  }

  private pump(): void {
    while (!this.disposed && this.activeCount < WEBHOOK_MAX_CONCURRENCY && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job) break;
      this.activeCount++;
      void this.deliver(job).finally(() => {
        this.activeCount--;
        this.pump();
      });
    }
  }

  private async deliver(job: WebhookJob): Promise<void> {
    if (this.disposed) return;
    const secret = this.opts.getConfig().webhookSecret;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Self-ID": String(this.opts.getSelfId()),
    };
    if (secret) {
      headers["X-Signature"] = computeWebhookSignature(job.body, secret);
    }

    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timeoutTimer = setTimeout(() => {
      controller.abort();
    }, this.opts.timeoutMs);
    if (typeof timeoutTimer.unref === "function") {
      timeoutTimer.unref();
    }

    let shouldRetry = false;
    try {
      const resp = await this.opts.fetchImpl(job.url, {
        method: "POST",
        headers,
        body: job.body,
        signal: controller.signal,
      });
      if (resp.ok) {
        await resp.body?.cancel();
        return;
      }
      await resp.body?.cancel();
      shouldRetry = resp.status >= 500 || resp.status === 429;
      this.opts.ctx.logger.warn("Webhook returned non-2xx status", {
        url: job.url,
        status: resp.status,
        attempt: job.attempt,
      });
    } catch (err) {
      if (this.disposed) return;
      shouldRetry = true;
      this.opts.ctx.logger.warn("Webhook delivery failed", {
        url: job.url,
        attempt: job.attempt,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timeoutTimer);
      this.activeControllers.delete(controller);
    }

    if (shouldRetry && !this.disposed && job.attempt < this.opts.maxRetries) {
      const delay = this.opts.baseRetryMs * Math.pow(2, job.attempt);
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(delay * 0.2)));
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        if (this.disposed) return;
        this.queue.push({ url: job.url, body: job.body, attempt: job.attempt + 1 });
        this.pump();
      }, delay + jitter);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.retryTimers.add(timer);
    }
  }
}

function resolveBuiltinWebSocket(): BuiltinWebSocketCtor | null {
  const candidate = (globalThis as { WebSocket?: unknown }).WebSocket;
  return typeof candidate === "function" ? (candidate as BuiltinWebSocketCtor) : null;
}

function extractMessageEventData(event: unknown): string | Uint8Array | undefined {
  if (!isRecord(event)) return undefined;
  const data = event.data;
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return undefined;
}

function extractHttpParams(req: RouterRequest): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(req.query)) {
    params[k] = Array.isArray(v) ? v[0] : v;
  }
  if (isRecord(req.body)) {
    if (isRecord(req.body.params)) {
      Object.assign(params, req.body.params);
    } else {
      Object.assign(params, req.body);
    }
  }
  return params;
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== target) continue;
    if (typeof v === "string") return v;
    if (Array.isArray(v) && v.length > 0) return v[0];
  }
  return undefined;
}

function readQueryParam(
  query: Record<string, string | string[]>,
  name: string,
): string | undefined {
  const v = query[name];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.length > 0) return v[0];
  return undefined;
}
