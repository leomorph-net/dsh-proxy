import type { Context } from '@deepseek-ai/cordis';

/** Routing modes the section accepts. */
export type ProxyModeValue = 'direct' | 'system' | 'manual';

/** Resolved shape of the `dsh-proxy` profile entry config. */
export interface ProxySection {
	mode?: ProxyModeValue;
	enabled?: boolean;
	proxy?: string;
	noProxy?: string[];
	exportEnv?: boolean;
	/** Always route loopback (localhost, 127.0.0.0/8, ::1, 0.0.0.0) direct. Default true. */
	bypassLoopback?: boolean;
}

/** Normalized config the engine consumes (output of resolveConfig). */
export interface EffectiveConfig {
	mode: ProxyModeValue;
	proxy?: string;
	noProxy: string[];
	exportEnv: boolean;
	bypassLoopback: boolean;
}

/** Normalized proxy spec produced by detectSystemProxy / parseScutilProxy. */
export interface SystemProxySpec {
	httpProxy?: string;
	httpsProxy?: string;
	socksProxy?: string;
	noProxy: string[];
	pac: boolean;
}

/** Undici dispatcher instance type (loose — undici ships its own types). */
export interface DispatcherLike {
	dispatch(options: unknown, handler: unknown): boolean;
	close(): Promise<void>;
	destroy(): Promise<void>;
}

/** Last apply result, never a connectivity guarantee or per-request route. */
export interface RouteStatus {
	selectedMode: ProxyModeValue;
	generation: number;
	code: 'direct' | 'applied' | 'system-detection-error' | 'system-unavailable' | 'system-apply-error' | 'manual-missing' | 'manual-apply-error';
	route: 'baseline' | 'http(s)' | 'socks5';
	source: 'none' | 'manual' | 'environment' | 'macos';
	httpEndpoint: string | null;
	httpsEndpoint: string | null;
	bypassLoopback: boolean;
	noProxyCount: number;
}

export interface SwitchEngine {
	apply(config: ProxySection): void;
	restore(): void;
	getStatus(): RouteStatus | null;
	/** Activate per-session routing (called when the agent registry mounts). */
	setSessionResolver(resolveSessionRoute: () => SessionRoute | null): void;
	/** Retire cached route dispatchers whose route key no longer exists. */
	syncSessionRoutes(keys: string[]): void;
}

/** Modes a per-session route accepts (absence follows the global mode). */
export type SessionRouteMode = 'direct' | 'system' | 'manual';

/** Normalized per-session route (output of normalizeSessionRoute). */
export interface SessionRoute {
	mode: SessionRouteMode;
	/** manual only. */
	proxy?: string;
	noProxy: string[];
	bypassLoopback: boolean;
}

/** One table entry as returned by list(). */
export type SessionRouteEntry = SessionRoute & { sessionId: string };

export interface SessionRouteTable {
	setPruner(isAlive: (sessionId: string) => boolean): void;
	onChange(listener: (keys: string[]) => void): void;
	set(sessionId: string, route: SessionRoute | null): void;
	get(sessionId: string): SessionRoute | null;
	list(): SessionRouteEntry[];
	size(): number;
	prune(): void;
	load(): void;
	save(): void;
}

export const name: string;
export const inject: string[];
export const PROXY_SETTINGS_NAMESPACE: 'dsh-proxy';
export const PROXY_ONLY_ENV_KEYS: string[];
export const NO_PROXY_ENV_KEYS: string[];
export const PROXY_ENV_KEYS: string[];
export const PROXY_MODES: ProxyModeValue[];
export const SESSION_ROUTE_MODES: SessionRouteMode[];
export const ProxyMode: unknown;
export const Config: unknown;

export function resolveMode(config?: ProxySection): ProxyModeValue;
export function resolveConfig(config?: ProxySection): EffectiveConfig;
export function parseNoProxyList(value?: string): string[];
export const LOOPBACK_NO_PROXY: string[];
export function isLoopbackHostname(hostname: string): boolean;
export function mergeLoopbackNoProxy(rules: string[]): string[];
export function matchesNoProxy(hostname: string, port: string | null, rules: string[]): boolean;
export function buildDispatcher(config: ProxySection & { proxy: string }): DispatcherLike;
export function buildSystemDispatcher(detected: SystemProxySpec | null, bypassLoopback?: boolean): DispatcherLike;
export function parseScutilProxy(text: string): SystemProxySpec;
export function detectSystemProxy(
	platform?: string,
	env?: Record<string, string | undefined>
): SystemProxySpec | null;
export function createEngine(
	logger: unknown,
	hooks?: { onSessionRouterCreated?(router: DispatcherLike): void }
): SwitchEngine;
export function sessionIdOf(agent: unknown): string | null;
export function normalizeSessionRoute(
	input: unknown,
	defaults?: { bypassLoopback?: boolean }
): SessionRoute;
export function sessionRouteKey(route: SessionRoute): string;
export function createSessionRouteTable(options?: {
	dir?: string;
	logger?: unknown;
	bypassLoopbackDefault?: boolean;
}): SessionRouteTable;
export function createProxyCommandHandler(deps: {
	table?: SessionRouteTable;
	getStatus?: () => RouteStatus | null;
	logger?: unknown;
}): (invocation: { agent?: unknown; rawInput?: string }) => Promise<{ kind: 'success' | 'error'; text?: string }>;
export const SessionRoutingDispatcher: DispatcherLike;
export function apply(ctx: Context, config?: ProxySection | { get(): ProxySection }): void;
