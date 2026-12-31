/**
 * Standalone MIT structural TypeScript interfaces mirroring `@y7nt/sdk`.
 *
 * Allows every plugin in Y7NT-Plugins to build and typecheck independently
 * in CI without requiring `@y7nt/sdk` to be published on npm.
 */

export type PluginMode = "gui" | "headless";

export type RuntimeMode = PluginMode;

export type PluginPlatform = "win32" | "linux" | "darwin";

export type PluginPermission =
  | "ipc:observe"
  | "ipc:transform"
  | "native:read"
  | "native:listener"
  | "native:service"
  | "preload:register"
  | "scheme:register"
  | "window:observe"
  | "window:control"
  | "router:http"
  | "router:ws"
  | "storage:global"
  | "storage:account"
  | "fs:plugin-data"
  | "network:external"
  | (string & {});

/** Three-tier host permission classification for Manifest vNext plugins. */
export type PermissionTier = "safe" | "elevated" | "kernel";

/** Declarative security profile matching `@y7nt/sdk`. */
export type PluginSecurityProfile = "safe" | "bot";

/** Catalog category matching `@y7nt/sdk`. */
export type PluginCategory =
  | "store"
  | "essentials"
  | "privacy"
  | "theme"
  | "devtools"
  | "utility"
  | "bot";

export interface PermissionDescription {
  tier: PermissionTier;
  label: string;
  description: string;
}

export interface PermissionGrantRecord {
  pluginId: string;
  tier: PermissionTier;
  granted: string[];
  grantedAt: string;
  manifestVersion?: number;
  pluginVersion?: string;
}

export interface PluginEnginesSpec {
  /** Semver range for Y7NT host runtime (e.g. ">=0.9.0"). */
  y7nt: string;
  /** Optional Node.js semver range (e.g. ">=22.0.0"). */
  node?: string;
  /** Optional Electron semver range (e.g. ">=40.0.0"). */
  electron?: string;
  /** Optional QQNT version range or list. */
  qqnt?: string;
}

export interface PluginIpcChannelsSpec {
  /** Explicitly allowed ipcRenderer.invoke channels for this plugin renderer. */
  invoke?: string[];
  /** Explicitly allowed ipcRenderer.on event channels for this plugin renderer. */
  events?: string[];
}

export type PluginLifecycleReason = "reload" | "disable" | "uninstall" | "shutdown";

export interface PluginEntryPoints {
  /** Main-process entrypoint (relative to plugin root). */
  main?: string;
  /** Preload script entrypoint (relative to plugin root). */
  preload?: string;
  /** Renderer entrypoint (relative to plugin root). */
  renderer?: string;
}

export interface ManifestSchemePrivileges {
  standard?: boolean;
  secure?: boolean;
  bypassCSP?: boolean;
  allowServiceWorkers?: boolean;
  supportFetchAPI?: boolean;
  corsEnabled?: boolean;
  stream?: boolean;
  codeCache?: boolean;
}

export interface ManifestSchemeSpec {
  scheme: string;
  privileges: ManifestSchemePrivileges;
}

export interface PluginServicesSpec {
  /** Service identifiers exported by this plugin. */
  provides?: string[];
  /** Hard service dependencies; plugin will not activate until satisfied. */
  required?: string[];
  /** Optional service dependencies; passed if available at activation. */
  optional?: string[];
}

export interface PluginConfigFieldSchema {
  type: "boolean" | "string" | "number" | "integer" | "enum" | "array" | "object";
  title?: string;
  description?: string;
  default?: unknown;
  secret?: boolean;
  enum?: Array<string | number | boolean>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: PluginConfigFieldSchema;
  properties?: Record<string, PluginConfigFieldSchema>;
}

export interface ManifestVNext {
  /** Schema identifier; 2 denotes Manifest vNext. */
  manifestVersion?: 2;
  /** Unique reverse-domain or kebab-case plugin identifier. */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Semantic version string. */
  version: string;
  /** Optional short description. */
  description?: string;
  /** Optional author metadata. */
  author?: string | { name: string; url?: string; email?: string };
  /** Optional SPDX license identifier. */
  license?: string;
  /** Optional homepage / repository URL. */
  homepage?: string;
  /** Optional registry category slug matching `@y7nt/sdk`. */
  category?: PluginCategory;
  /** Optional security profile required by this plugin ("safe" | "bot"). */
  securityProfile?: PluginSecurityProfile;
  /** Optional list of legacy LiteLoaderQQNT v4 plugin IDs/slugs replaced by this plugin. */
  replaces?: string[];
  /** Optional safe relative path to a plugin icon inside the plugin directory. */
  icon?: string;
  /** Runtime compatibility constraints. */
  engines: PluginEnginesSpec;
  /** Supported host runtime modes. */
  mode: PluginMode[];
  /** Supported operating systems. */
  platforms: PluginPlatform[];
  /** Process entrypoints relative to the plugin directory. */
  entry: PluginEntryPoints;
  /** Explicitly declared renderer IPC channel allowlist for zero-preload plugins. */
  ipcChannels?: PluginIpcChannelsSpec;
  /** Custom Electron protocol schemes merged pre-ready by the host. */
  schemes?: ManifestSchemeSpec[];
  /** Requested host capabilities / permissions. */
  permissions?: PluginPermission[];
  /** Service dependency graph declarations. */
  services?: PluginServicesSpec;
  /** Declarative configuration schema rendered by the host settings UI. */
  configSchema?: Record<string, PluginConfigFieldSchema>;
}

export interface PluginRegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  category: string;
  securityProfile: PluginSecurityProfile;
  tier: PermissionTier;
  permissions: PluginPermission[];
  replaces: string[];
  zipUrl: string;
  sha256: string;
  sizeBytes: number;
}

export interface PluginRegistry {
  schemaVersion: 1;
  generatedAt: string;
  releaseBaseUrl: string;
  plugins: PluginRegistryEntry[];
}

export type EffectDisposer = () => void | Promise<void>;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  timestamp: number;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: unknown;
}

export interface ScopedLogger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  child(subScope: string): ScopedLogger;
  /** Returns recent structured log entries from the host ring buffer. */
  recent(limit?: number): LogEntry[];
}

export interface PluginPaths {
  /** Absolute directory containing the plugin package. */
  pluginDir: string;
  /** Persistent global data directory for this plugin. */
  dataDir: string;
  /** Persistent configuration directory for this plugin. */
  configDir: string;
  /** Ephemeral cache directory for this plugin. */
  cacheDir: string;
  /** Log directory assigned to this plugin. */
  logsDir: string;
  /** Base directory for per-account isolated stores. */
  accountsDir: string;
}

export interface AccountIsolateStore {
  /** Account identifier owning this isolated store (e.g. UIN). */
  readonly accountId: string;
  /** Optional UID associated with the account. */
  readonly uid?: string;
  /** Absolute path to the account-scoped plugin data directory. */
  readonly dataDir: string;
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): boolean;
  has(key: string): boolean;
  keys(): string[];
  /** Clears in-memory entries (does not delete persisted disk files unless specified). */
  clear(options?: { removeFiles?: boolean }): void;
  /** Persists current state to disk. */
  flush(): Promise<void>;
  /** Registers a disposer automatically executed when this account logs out or unloads. */
  effect(dispose: EffectDisposer): EffectDisposer;
  /** Creates (or returns) a strictly contained child namespace store. */
  namespace?(name: string): AccountIsolateStore;
  /** Runs all registered effect disposers for this account isolate. */
  dispose?(): void | Promise<void>;
}

export interface WatchdogMetrics {
  pluginId: string;
  invocations: number;
  errors: number;
  timeouts: number;
  consecutiveErrors: number;
  circuitOpen: boolean;
  circuitOpenedAt?: number;
  lastDurationMs: number;
  maxDurationMs: number;
  avgDurationMs: number;
}

export interface PluginServiceRegistry {
  register<T>(serviceId: string, impl: T): EffectDisposer;
  get<T>(serviceId: string): T | undefined;
  has(serviceId: string): boolean;
  list(): string[];
}

export interface PluginConfigApi<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  get(): TConfig;
  set(next: TConfig): Promise<void>;
  patch(partial: Partial<TConfig>): Promise<TConfig>;
  onChange(handler: (next: TConfig, prev: TConfig) => void): EffectDisposer;
}

/** Origin tag preventing self-echo loops between UI and Bot traffic. */
export type KernelOrigin = "ui" | "bot" | "host" | "kernel" | (string & {});

export interface KernelEventMeta {
  service: string;
  event: string;
  origin: KernelOrigin;
  uin?: string;
  sessionId?: string;
  timestamp: number;
  mirrored?: boolean;
}

export interface AccountIdentity {
  uin: string;
  uid?: string;
  nick?: string;
  sessionId?: string;
}

export interface NodeIQQNTWrapperEngineLike {
  initWithDeskTopConfig?(config: Record<string, unknown>, adapter?: unknown): unknown;
  initWithMobileConfig?(config: Record<string, unknown>, adapter?: unknown): unknown;
  initLog?(...args: unknown[]): unknown;
  setLogLevel?(level: number): void;
  readyToShow?(): void;
  getDeviceInfo?(): Record<string, unknown>;
  destroy?(): void;
  [key: string]: unknown;
}

export interface NodeIQQNTWrapperSessionLike {
  init?(...args: unknown[]): unknown;
  close?(...args: unknown[]): unknown;
  onLine?(...args: unknown[]): unknown;
  offLine?(...args: unknown[]): unknown;
  offLineSync?(...args: unknown[]): unknown;
  getSessionId?(): string;
  getAccountPath?(...args: unknown[]): string;
  [key: string]: unknown;
}

export interface WrapperExports {
  NodeIQQNTWrapperEngine?: {
    get(): NodeIQQNTWrapperEngineLike;
    [key: string]: unknown;
  };
  NodeIQQNTWrapperSession?: {
    create?(): NodeIQQNTWrapperSessionLike;
    getNTWrapperSession?(...args: unknown[]): NodeIQQNTWrapperSessionLike | undefined;
    [key: string]: unknown;
  };
  NodeIQQNTStartupSessionWrapper?: {
    create?(): unknown;
    createWithModuleList?(...args: unknown[]): unknown;
    getSessionIdList?(): string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type KernelListenerHandler = (
  args: readonly unknown[],
  meta: KernelEventMeta,
) => void | Promise<void>;

export interface KernelServiceProxy<TService = Record<string, unknown>> {
  readonly name: string;
  readonly raw: TService;
  call<TResult = unknown>(
    method: string,
    args?: readonly unknown[],
    options?: { origin?: KernelOrigin },
  ): TResult;
}

export interface MulticastHub {
  subscribe(
    serviceName: string,
    eventName: string,
    handler: KernelListenerHandler,
    options?: {
      ignoreOrigins?: KernelOrigin[];
      pluginId?: string;
    },
  ): EffectDisposer;
  subscribeService(
    serviceName: string,
    listener: Record<string, (...args: unknown[]) => unknown>,
    options?: {
      ignoreOrigins?: KernelOrigin[];
      pluginId?: string;
    },
  ): EffectDisposer;
  dispatch(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    origin?: KernelOrigin,
  ): void;
  getSubscriberCount(serviceName?: string): number;
  dispose(): void;
}

export interface SessionLifecycleEvents {
  onWrapperLoaded?(wrapper: WrapperExports): void;
  onWrapperEngineInit?(engine: NodeIQQNTWrapperEngineLike): void;
  onSessionCreated?(session: NodeIQQNTWrapperSessionLike, identity?: Partial<AccountIdentity>): void;
  onLogin?(identity: AccountIdentity, session: NodeIQQNTWrapperSessionLike): void;
  onLogout?(identity: Partial<AccountIdentity> & { reason?: string }): void;
  onSessionDestroyed?(identity?: Partial<AccountIdentity>): void;
}

export interface NativeKernelApi {
  readonly wrapper: WrapperExports | undefined;
  readonly engine: NodeIQQNTWrapperEngineLike | undefined;
  readonly session: NodeIQQNTWrapperSessionLike | undefined;
  readonly currentAccount: AccountIdentity | undefined;
  readonly hub: MulticastHub;
  getService<TService = Record<string, unknown>>(name: string): KernelServiceProxy<TService> | undefined;
  onLifecycle<K extends keyof SessionLifecycleEvents>(
    event: K,
    handler: NonNullable<SessionLifecycleEvents[K]>,
  ): EffectDisposer;
  isLoggedIn(): boolean;
  listServices(): string[];
}

export type PreloadScriptType = "frame" | "service-worker";

export interface PreloadEntry {
  id: string;
  type: PreloadScriptType;
  filePath: string;
  ownerId?: string;
  priority?: number;
}

export interface UnifiedPreloadRegistry {
  register(entry: PreloadEntry, sessionPartition?: string): EffectDisposer;
  list(sessionPartition?: string): PreloadEntry[];
  unregister(id: string, sessionPartition?: string): boolean;
  sync(sessionPartition?: string): void;
}

export interface SchemeDefinition {
  scheme: string;
  privileges: ManifestSchemePrivileges;
  ownerId?: string;
}

export type IpcDirection = "up" | "down";

export interface IpcPacket<TPayload = unknown> {
  channel: string;
  direction: IpcDirection;
  args: TPayload[];
  webContentsId?: number;
  origin?: string;
  timestamp: number;
}

export type IpcObserveHandler<TPayload = unknown> = (
  packet: Readonly<IpcPacket<TPayload>>,
) => void | Promise<void>;

export type IpcTransformResult<TPayload = unknown> =
  | { action: "pass" }
  | { action: "replace"; args: TPayload[] }
  | { action: "drop"; reason?: string };

export type IpcTransformHandler<TPayload = unknown> = (
  packet: IpcPacket<TPayload>,
) => IpcTransformResult<TPayload> | Promise<IpcTransformResult<TPayload>>;

export interface IpcBus {
  observe<TPayload = unknown>(
    channel: string,
    handler: IpcObserveHandler<TPayload>,
    options?: { direction?: IpcDirection; pluginId?: string },
  ): EffectDisposer;
  transform<TPayload = unknown>(
    channel: string,
    handler: IpcTransformHandler<TPayload>,
    options?: { direction?: IpcDirection; priority?: number; pluginId?: string },
  ): EffectDisposer;
  emit<TPayload = unknown>(packet: IpcPacket<TPayload>): Promise<IpcTransformResult<TPayload>>;
}

export type WindowRole =
  | "main"
  | "login"
  | "settings"
  | "tray-popup"
  | "chat"
  | "media"
  | "devtools"
  | "unknown";

export interface TrackedWindow {
  readonly id: number;
  readonly webContentsId: number;
  readonly role: WindowRole;
  readonly url: string;
  readonly title: string;
  readonly createdAt: number;
  isDestroyed(): boolean;
  isVisible(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

export interface SettingsSchemaField extends PluginConfigFieldSchema {
  key: string;
}

export interface SettingsPageRegistration {
  id: string;
  title: string;
  icon?: string;
  order?: number;
  fields?: SettingsSchemaField[];
  pageUrl?: string;
}

export interface RendererIpcBridge {
  invoke<TResult = unknown>(channel: string, ...args: unknown[]): Promise<TResult>;
  on(channel: string, listener: (...args: unknown[]) => void): EffectDisposer;
}

export interface RendererToolkitApi extends RendererIpcBridge {
  readonly pluginId?: string;
  readonly ipc?: Readonly<RendererIpcBridge>;
  registerSettingsPage?(page: SettingsPageRegistration): EffectDisposer;
  getConfig?<T = Record<string, unknown>>(): Promise<T>;
  patchConfig?<T = Record<string, unknown>>(partial: Partial<T>): Promise<T>;
}

export interface ElectronHostApi {
  readonly preloads: UnifiedPreloadRegistry;
  readonly ipc: IpcBus;
  registerScheme(definition: SchemeDefinition): EffectDisposer;
  listSchemes(): SchemeDefinition[];
  listWindows(): TrackedWindow[];
  getWindowsByRole(role: WindowRole): TrackedWindow[];
  onWindowCreated(handler: (win: TrackedWindow) => void): EffectDisposer;
  onWindowDestroyed(handler: (windowId: number) => void): EffectDisposer;
  registerSettingsPage(page: SettingsPageRegistration): EffectDisposer;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface RouterRequest {
  readonly method: HttpMethod;
  readonly path: string;
  readonly rawUrl: string;
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly rawBody?: Uint8Array;
  readonly body?: unknown;
  readonly authenticated: boolean;
}

export interface RouterResponse {
  status(code: number): RouterResponse;
  header(name: string, value: string): RouterResponse;
  json(data: unknown): void;
  text(content: string, contentType?: string): void;
  send(body: Uint8Array | string, contentType?: string): void;
  empty(code?: number): void;
  readonly sent: boolean;
}

export type RouteHandler = (
  req: RouterRequest,
  res: RouterResponse,
) => void | Promise<void>;

export interface WsConnection {
  readonly id: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly authenticated: boolean;
  readonly bufferedAmount?: number;
  readonly readyState?: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  ping?(data?: Uint8Array | string): void;
  pong?(data?: Uint8Array | string): void;
  onMessage(handler: (data: string | Uint8Array, isBinary: boolean) => void): EffectDisposer;
  onClose(handler: (code: number, reason: string) => void): EffectDisposer;
  onError(handler: (err: Error) => void): EffectDisposer;
  onPong?(handler: (data: Uint8Array) => void): EffectDisposer;
}

export type WsHandler = (conn: WsConnection) => void | Promise<void>;

export interface SseConnection {
  readonly id: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly authenticated: boolean;
  readonly closed: boolean;
  readonly bufferedAmount: number;
  send(event: string, data: unknown, id?: string): boolean;
  comment(text?: string): boolean;
  close(): void;
  onClose(handler: () => void): EffectDisposer;
}

export type SseHandler = (conn: SseConnection) => void | Promise<void>;

export interface RouteOptions {
  /** Whether host Bearer authentication is required (default: true). */
  auth?: boolean;
}

export interface SseRouteOptions extends RouteOptions {}

export interface PluginRouter {
  readonly authBasePath: string;
  readonly publicBasePath: string;
  readonly pageBasePath: string;
  get(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  post(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  put(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  patch(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  delete(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  route(
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    options?: RouteOptions,
  ): EffectDisposer;
  sse?(path: string, handler: SseHandler, options?: SseRouteOptions): EffectDisposer;
  ws(path: string, handler: WsHandler, options?: RouteOptions): EffectDisposer;
  static(prefix: string, directory: string, options?: RouteOptions): EffectDisposer;
}

export interface PluginContext<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  readonly manifest: ManifestVNext;
  readonly mode: RuntimeMode;
  readonly paths: PluginPaths;
  readonly logger: ScopedLogger;
  readonly config: PluginConfigApi<TConfig>;
  readonly services: PluginServiceRegistry;
  readonly electron: ElectronHostApi;
  readonly native: NativeKernelApi;
  readonly router: PluginRouter;
  readonly lifecycleReason?: PluginLifecycleReason;
  isolate(accountId: string, uid?: string): AccountIsolateStore;
  effect(dispose: EffectDisposer): EffectDisposer;
  getMetrics(): WatchdogMetrics;
}

export interface PluginLifecycleHooks<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  activate?(ctx: PluginContext<TConfig>): void | Promise<void>;
  deactivate?(ctx: PluginContext<TConfig>): void | Promise<void>;
}
