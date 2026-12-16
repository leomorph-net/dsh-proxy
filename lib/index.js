/**
 * @tr1v3r/dsh-proxy — runtime-switchable outbound proxy for the DeepSeek Harness.
 *
 * The `dsh-proxy` profile entry config is hot-reloaded by DSH. It routes every
 * in-process `globalThis.fetch` request through an HTTP(S)
 * CONNECT proxy or a SOCKS5 proxy — and flips back to direct — without
 * restarting dsh. Child processes spawned after a switch (bash tool curl/git,
 * MCP stdio servers) follow along through exported HTTP(S)_PROXY/NO_PROXY
 * variables.
 *
 * Mechanics: DSH and pi-ai issue LLM/web requests via `globalThis.fetch`,
 * which reads the well-known global dispatcher slot
 * (`Symbol.for('undici.globalDispatcher.1')`). Swapping that dispatcher
 * redirects all undici-based outbound traffic in the process.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Agent, Dispatcher, EnvHttpProxyAgent, Socks5ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import z from '@deepseek-ai/schemastery';

/** Cordis plugin tree id (independent of the npm package name). */
export const name = 'dsh-proxy';
/** No hard service dependencies; settings is injected opportunistically. */
export const inject = [];

/** Settings namespace matching the plugin's profile entry id. */
export const PROXY_SETTINGS_NAMESPACE = 'dsh-proxy';

/** Routing modes the section accepts. `system` follows the ambient proxy. */
export const ProxyMode = z.union([z.const('direct'), z.const('system'), z.const('manual')]);

/** Live schema of the `dsh-proxy` profile entry config. */
export const Config = z.object({
	/**
	 * Routing mode: `direct` (no proxy), `system` (follow the OS/ambient proxy)
	 * or `manual` (use the `proxy` URL below). When omitted, the deprecated
	 * `enabled` flag decides (`false` → direct, `true` → manual).
	 */
	mode: ProxyMode,
	/** Deprecated master switch; superseded by `mode`. `false` routes direct. */
	enabled: z.boolean().default(false),
	/** Proxy URL: http(s)://host:port or socks5://[user:pass@]host:port. */
	proxy: z.string(),
	/** Hosts that bypass the proxy (curl-style: host, .suffix, host:port, *). */
	noProxy: z.array(z.string()),
	/**
	 * Named proxy URLs offered to the per-session switcher (settings UI +
	 * conversation button menu). Storage only: session routes carry the
	 * explicit URL, so entries here never influence the global mode.
	 */
	proxies: z.array(z.object({ name: z.string(), url: z.string() })),
	/** Also export HTTP(S)_PROXY/NO_PROXY env to child processes (manual only). */
	exportEnv: z.boolean().default(true),
	/**
	 * Always route loopback traffic (localhost, 127.0.0.0/8, ::1, 0.0.0.0)
	 * direct, regardless of noProxy rules. Default true; set false to route
	 * loopback through the proxy like any other host.
	 */
	bypassLoopback: z.boolean().default(true)
}).volatile();

/** Every routing mode the section accepts (for validation/display). */
export const PROXY_MODES = ['direct', 'system', 'manual'];

/**
 * Resolve the effective routing mode from a resolved section, honoring the
 * deprecated `enabled` flag only when `mode` is absent.
 * @param config - resolved section ({ mode, enabled, ... }).
 * @returns one of `direct` | `system` | `manual`.
 */
export function resolveMode(config) {
	const mode = config?.mode;
	if (PROXY_MODES.includes(mode)) return mode;
	return config?.enabled === true ? 'manual' : 'direct';
}

/**
 * Normalize a resolved section into the effective config the engine consumes.
 * Backward compatible: `{ enabled: true, proxy }` still means manual mode.
 * @param config - resolved section or raw entry object.
 * @returns { mode, proxy, noProxy, exportEnv, bypassLoopback }.
 */
export function resolveConfig(config) {
	const source = config ?? {};
	return {
		mode: resolveMode(source),
		proxy: source.proxy,
		noProxy: source.noProxy ?? [],
		exportEnv: source.exportEnv ?? true,
		bypassLoopback: source.bypassLoopback ?? true
	};
}

/** Default loopback set merged into exported NO_PROXY (see {@link isLoopbackHostname}). */
export const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1'];

/**
 * Whether `hostname` is a loopback literal. Covers the `localhost` name,
 * every address in 127.0.0.0/8, `::1` (any case, brackets already stripped
 * by {@link matchesNoProxy}/`originParts`) and the this-host address 0.0.0.0.
 * @param hostname - request host (lowercase FQDN or IP literal).
 * @returns true when the host is loopback.
 */
export function isLoopbackHostname(hostname) {
	let host = String(hostname ?? '').toLowerCase().replace(/^\[(.+)\]$/, '$1');
	if (!host) return false;
	// WHATWG URL keeps the FQDN root label: `http://localhost./x` arrives as
	// hostname `localhost.` — normalize a single trailing dot away.
	if (host.endsWith('.') && !host.endsWith('..')) host = host.slice(0, -1);
	if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
	// 127.0.0.0/8: any address whose dotted-quad form starts with 127.
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Merge user noProxy rules with the default loopback set. Deduplicate only
 * identical trimmed tokens, preserving user spelling and order. External
 * NO_PROXY consumers need not share our internal hostname equivalences.
 * @param rules - user noProxy entries.
 * @returns merged list, user rules first, loopback entries appended.
 */
export function mergeLoopbackNoProxy(rules) {
	const seen = new Set();
	const add = (value) => {
		const key = String(value ?? '').trim();
		// Keep standard defaults even when a user supplied a variant: e.g. curl
		// does not match 127.0.0.1 with `127.0.0.1.` or ::1 with `[::1]`.
		// Do not infer cross-client equivalence for case, dots or brackets.
		if (!key || seen.has(key)) return;
		seen.add(key);
		merged.push(String(value).trim());
	};
	const merged = [];
	for (const rule of rules ?? []) add(rule);
	for (const rule of LOOPBACK_NO_PROXY) add(rule);
	return merged;
}

/**
 * Split a curl-style `no_proxy` value into rules (comma-separated).
 * @param value - raw `NO_PROXY`/`no_proxy` string.
 * @returns trimmed, non-empty rules.
 */
export function parseNoProxyList(value) {
	if (!value) return [];
	return String(value)
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean);
}

/** Env keys that carry the proxy URL itself (exported to child processes). */
export const PROXY_ONLY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
/** Env keys that carry the bypass list. */
export const NO_PROXY_ENV_KEYS = ['NO_PROXY', 'no_proxy'];
/** Every env key this plugin may read or write (snapshot + restore surface). */
export const PROXY_ENV_KEYS = [...PROXY_ONLY_ENV_KEYS, ...NO_PROXY_ENV_KEYS];

/** Grace period before force-destroying a retired dispatcher's sockets. */
const RETIRE_DESTROY_MS = 30_000;

/** Canonical proxy protocol → dispatcher factory. */
const PROXY_AGENT_FACTORIES = {
	// `noProxy` frozen to '': undici's EnvHttpProxyAgent re-reads the live
	// NO_PROXY/no_proxy env on every parse and would silently re-apply an
	// operator or exported bypass list on the HTTP leg only, diverging from
	// the SOCKS leg. RoutingDispatcher owns all noProxy routing instead.
	http: (url) => new EnvHttpProxyAgent({ httpProxy: url, httpsProxy: url, noProxy: '' }),
	https: (url) => new EnvHttpProxyAgent({ httpProxy: url, httpsProxy: url, noProxy: '' }),
	socks5: (url) => new Socks5ProxyAgent(url)
};

/** URL scheme aliases folded onto a canonical protocol. */
const PROTOCOL_ALIASES = { socks5h: 'socks5', socks: 'socks5' };

/**
 * Whether a request to `hostname`:`port` matches a noProxy rule list.
 * Semantics mirror undici's EnvHttpProxyAgent (bare entries match the host
 * and its dot-boundary subdomains; `host:port` pins the port; `*` matches
 * everything). A leading dot or `*.` prefix is accepted as a synonym of the
 * bare entry (`.internal.example` ≡ `internal.example`).
 * @param hostname - lowercase request host (FQDN or IP literal).
 * @param port - request port as string, or null when unknown.
 * @param rules - raw noProxy entries (whitespace tolerated).
 * @returns true when the request must bypass the proxy.
 */
export function matchesNoProxy(hostname, port, rules) {
	const host = String(hostname ?? '').toLowerCase();
	if (!host || !rules?.length) return false;
	const portNumber = port == null ? null : Number(port);
	for (const rawRule of rules) {
		const rule = String(rawRule ?? '').trim().toLowerCase();
		if (!rule) continue;
		if (rule === '*') return true;
		let candidate = rule;
		let rulePort = null;
		const colon = rule.lastIndexOf(':');
		if (colon !== -1 && rule.indexOf(':') === colon) {
			candidate = rule.slice(0, colon);
			rulePort = rule.slice(colon + 1);
		}
		if (candidate.startsWith('[') && candidate.endsWith(']')) candidate = candidate.slice(1, -1);
		if (candidate.startsWith('.')) candidate = candidate.slice(1);
		if (candidate.startsWith('*.')) candidate = candidate.slice(2);
		if (!candidate) continue;
		if (rulePort !== null && Number(rulePort) !== portNumber) continue;
		if (host === candidate || host.endsWith('.' + candidate)) return true;
	}
	return false;
}

/**
 * @typedef {Object} OriginParts
 * @property {string} hostname - request host (lowercase).
 * @property {string} port - effective port, defaulted from the scheme.
 */

/**
 * Split a request origin (string or URL) into hostname/port. IPv6 literals
 * lose their brackets so matcher rules written either way ([::1] or ::1)
 * compare against the same host.
 * @returns {OriginParts | null} null when the origin is unusable.
 */
function originParts(origin) {
	try {
		const url = typeof origin === 'string' ? new URL(origin) : origin;
		if (!url?.hostname) return null;
		const hostname = url.hostname.replace(/^\[(.+)\]$/, '$1').toLowerCase();
		return { hostname, port: url.port || (url.protocol === 'https:' ? '443' : '80') };
	} catch {
		return null;
	}
}

/**
 * @typedef {Object} NormalizedProxy
 * @property {string} url - normalized proxy URL.
 * @property {string} protocol - canonical protocol (http|https|socks5).
 */

/** Normalize a proxy URL for undici: fold aliases onto canonical protocols. @returns {NormalizedProxy} */
function normalizeProxyUrl(raw) {
	const url = new URL(raw);
	const rawProtocol = url.protocol.replace(/:$/, '').toLowerCase();
	const protocol = PROTOCOL_ALIASES[rawProtocol] ?? rawProtocol;
	if (!Object.hasOwn(PROXY_AGENT_FACTORIES, protocol)) {
		throw new Error(`unsupported proxy protocol "${protocol}" (use http/https/socks5/socks5h)`);
	}
	url.protocol = `${protocol}:`;
	return { url: url.href, protocol };
}

/**
 * Dispatcher that sends matching origins direct and everything else through
 * a proxy dispatcher (needed for SOCKS, where undici has no built-in noProxy).
 */
class RoutingDispatcher extends Dispatcher {
	/** Marker so hosts/probes can recognize dsh-proxy dispatchers. */
	static kind = 'dsh-proxy';

	#direct;
	#proxied;
	#rules;
	#bypassLoopback;

	constructor(direct, proxied, rules, bypassLoopback) {
		super();
		this.#direct = direct;
		this.#proxied = proxied;
		this.#rules = rules;
		this.#bypassLoopback = bypassLoopback ?? false;
	}

	dispatch(options, handler) {
		const parts = originParts(options?.origin);
		const bypass = parts !== null
			&& (this.#bypassLoopback && isLoopbackHostname(parts.hostname)
				|| matchesNoProxy(parts.hostname, parts.port, this.#rules));
		return (bypass ? this.#direct : this.#proxied).dispatch(options, handler);
	}

	/** Fan a lifecycle call out to both inner dispatchers. */
	#fan(method) {
		return Promise.allSettled([this.#direct[method](), this.#proxied[method]()]).then(() => {});
	}

	close() {
		return this.#fan('close');
	}

	destroy() {
		return this.#fan('destroy');
	}
}

/**
 * Build the undici dispatcher for a resolved configuration. With noProxy
 * rules present, every protocol routes through {@link RoutingDispatcher} so
 * HTTP and SOCKS share the exact same matcher semantics.
 * @param config - resolved section: { enabled, proxy, noProxy, exportEnv }.
 * @returns an undici Dispatcher installing the described routing.
 * @throws when the proxy URL is unparseable or its protocol unsupported.
 */
/** Wrap `proxied` in the shared routing dispatcher when bypass routing exists. */
function withBypass(proxied, rules, bypassLoopback) {
	return rules?.length || bypassLoopback
		? new RoutingDispatcher(new Agent(), proxied, rules, bypassLoopback)
		: proxied;
}

export function buildDispatcher(config) {
	const { url, protocol } = normalizeProxyUrl(config.proxy);
	// noProxy deliberately NOT passed on: RoutingDispatcher owns routing so
	// HTTP and SOCKS paths apply identical matcher semantics.
	return withBypass(PROXY_AGENT_FACTORIES[protocol](url), config.noProxy, config.bypassLoopback ?? true);
}

/**
 * Build the dispatcher for `system` mode from a detected proxy spec.
 * HTTP(S) wins over SOCKS; both share one RoutingDispatcher so the bypass
 * list applies identically to every protocol.
 * @param detected - normalized {@link detectSystemProxy} result.
 * @param bypassLoopback - honor the section's loopback bypass (default true).
 * @returns an undici Dispatcher following the detected system proxy.
 */
export function buildSystemDispatcher(detected, bypassLoopback = true) {
	const rules = detected?.noProxy ?? [];
	if (detected?.httpProxy || detected?.httpsProxy) {
		// Both legs pinned explicitly so the agent never re-reads env for the
		// missing leg; RoutingDispatcher owns all bypass decisions instead.
		const http = detected.httpProxy ?? detected.httpsProxy;
		const https = detected.httpsProxy ?? detected.httpProxy;
		return withBypass(new EnvHttpProxyAgent({ httpProxy: http, httpsProxy: https, noProxy: '' }), rules, bypassLoopback);
	}
	if (detected?.socksProxy) {
		return withBypass(new Socks5ProxyAgent(detected.socksProxy), rules, bypassLoopback);
	}
	return new Agent();
}

/**
 * Parse `scutil --proxy` output (NeXTSTEP plist text) into a normalized proxy
 * spec. Handles HTTP/HTTPS/SOCKS explicit proxies and the `ExceptionsList`
 * bypass list. PAC / auto-discovery are reported via the `pac` flag (they
 * cannot be followed without executing the PAC script).
 * @param text - raw `scutil --proxy` stdout.
 * @returns { httpProxy?, httpsProxy?, socksProxy?, noProxy, pac } — values are
 * normalized proxy URLs; `noProxy` is always an array.
 */
export function parseScutilProxy(text) {
	const source = String(text ?? '');
	const bool = (key) => new RegExp(`\\b${key}\\s*:\\s*1\\b`).test(source);
	const str = (key) => source.match(new RegExp(`\\b${key}\\s*:\\s*([^\\s\\n]+)`))?.[1];
	const list = (key) => {
		const idx = source.indexOf(`${key} : <array>`);
		if (idx === -1) return [];
		const open = source.indexOf('{', idx);
		const close = open === -1 ? -1 : source.indexOf('}', open);
		if (open === -1 || close === -1) return [];
		return source
			.slice(open + 1, close)
			.split('\n')
			.map((line) => line.replace(/^\s*\d+\s*:\s*/, '').trim())
			.filter(Boolean);
	};

	const pac = bool('ProxyAutoConfigEnable') || bool('ProxyAutoDiscoveryEnable');
	const httpHost = bool('HTTPEnable') ? str('HTTPProxy') : undefined;
	const httpsHost = bool('HTTPSEnable') ? str('HTTPSProxy') : undefined;
	const socksHost = bool('SOCKSEnable') ? str('SOCKSProxy') : undefined;
	// Only read a port when its protocol is enabled, so a stale/disabled port
	// value can never leak into the normalized URL.
	const httpPort = httpHost ? str('HTTPPort') : undefined;
	const httpsPort = httpsHost ? str('HTTPSPort') : undefined;
	const socksPort = socksHost ? str('SOCKSPort') : undefined;

	return {
		httpProxy: httpHost ? `http://${httpHost}:${httpPort}` : undefined,
		httpsProxy: httpsHost ? `http://${httpsHost}:${httpsPort}` : undefined,
		socksProxy: socksHost ? `socks5://${socksHost}:${socksPort}` : undefined,
		noProxy: list('ExceptionsList'),
		pac
	};
}

/**
 * Detect the proxy the host expects outbound traffic to follow:
 * 1. `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` (+ `NO_PROXY`) env vars — the
 *    cross-platform baseline every proxy tool on macOS/Linux exports.
 * 2. macOS: the System Settings network-service proxies via `scutil --proxy`.
 *    (Windows registry and PAC follow-up are out of scope for now.)
 * @param platform - override for tests (defaults to process.platform).
 * @param env - override for tests (defaults to process.env).
 * @returns normalized spec (see {@link parseScutilProxy}) or null when no
 * usable proxy is configured.
 */
export function detectSystemProxy(platform = process.platform, env = process.env) {
	let httpProxy = env?.HTTP_PROXY || env?.http_proxy;
	let httpsProxy = env?.HTTPS_PROXY || env?.https_proxy;
	const noProxy = parseNoProxyList(env?.NO_PROXY ?? env?.no_proxy);

	// curl-style catch-all: honored only when the per-protocol vars are absent.
	// http(s) ALL_PROXY serves both legs; socks* ALL_PROXY routes via SOCKS5.
	const allProxy = env?.ALL_PROXY || env?.all_proxy;
	let socksProxy;
	if (allProxy && !httpProxy && !httpsProxy) {
		let scheme = '';
		try {
			scheme = new URL(allProxy).protocol.replace(/:$/, '').toLowerCase();
		} catch {
			scheme = '';
		}
		if (scheme === 'socks' || scheme === 'socks5' || scheme === 'socks5h') socksProxy = normalizeProxyUrl(allProxy).url;
		else {
			httpProxy = allProxy;
			httpsProxy = allProxy;
		}
	}

	if (httpProxy || httpsProxy) return { httpProxy, httpsProxy, socksProxy, noProxy, pac: false };
	if (socksProxy) return { httpProxy: undefined, httpsProxy: undefined, socksProxy, noProxy, pac: false };

	if (platform === 'darwin') {
		try {
			const text = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 5000 });
			const detected = parseScutilProxy(text);
			// PAC/WPAD scripts cannot be executed here; report nothing usable.
			if (detected.pac && !detected.httpProxy && !detected.httpsProxy && !detected.socksProxy) return null;
			return detected;
		} catch {
			return null;
		}
	}

	return null;
}

/** Snapshot of env keys this engine may overwrite (value = previous or null). */
function snapshotEnv() {
	const snapshot = {};
	for (const key of PROXY_ENV_KEYS) snapshot[key] = key in process.env ? process.env[key] : null;
	return snapshot;
}

/** Restore the env snapshot taken before the first export. */
function restoreEnv(snapshot) {
	for (const [key, prior] of Object.entries(snapshot)) {
		if (prior === null) delete process.env[key];
		else process.env[key] = prior;
	}
}

/**
 * Create the export/restore side of the engine's env management.
 * Owns the snapshot and the record of values this engine itself wrote, so
 * operator values that appear mid-session are adopted into the snapshot
 * (preserved and restored) instead of being clobbered by the next hot switch.
 * @returns {object} with `export(config)` and `restore()`.
 */
function createEnvManager() {
	let snapshot = null;
	let exported = {};

	/** Drop everything this engine exported, restoring adopted values. */
	function restore() {
		if (!snapshot) return;
		restoreEnv(snapshot);
		snapshot = null;
		exported = {};
	}

	/**
	 * Export proxy env vars for child processes (never clobbering operator
	 * values) or, when the active config stops asking for export, restore.
	 * Env export is a manual-mode concept only — system mode must not write
	 * the vars it is reading.
	 * @param effective - normalized config: { mode, proxy, noProxy, exportEnv }.
	 */
	function sync(effective) {
		if (effective.mode !== 'manual' || !effective.proxy || effective.exportEnv === false) {
			restore();
			return;
		}
		const next = snapshot ?? snapshotEnv();
		// Bypass list exported to children: user rules merged with the default
		// loopback set (dedup) so loopback stays direct in curl/git too. With
		// bypassLoopback=false the in-process router ignores the loopback set,
		// so export exactly the user rules (previous behavior).
		const noProxy = effective.bypassLoopback === false
			? (effective.noProxy?.length ? effective.noProxy.join(',') : undefined)
			: mergeLoopbackNoProxy(effective.noProxy).join(',');
		for (const key of PROXY_ONLY_ENV_KEYS) {
			adoptOperatorValue(next, key);
			if (next[key] === null) {
				process.env[key] = effective.proxy;
				exported[key] = effective.proxy;
			}
		}
		for (const key of NO_PROXY_ENV_KEYS) {
			adoptOperatorValue(next, key);
			if (next[key] !== null) continue;
			if (noProxy) {
				process.env[key] = noProxy;
				exported[key] = noProxy;
			} else {
				delete process.env[key]; // clear a previously exported bypass list
				delete exported[key];
			}
		}
		snapshot = next;
	}

	/** Preserve a value the operator set mid-session instead of clobbering it. */
	function adoptOperatorValue(next, key) {
		const live = process.env[key];
		if (next[key] === null && live !== undefined && live !== exported[key]) next[key] = live;
	}

	return { sync, restore };
}

/** Gracefully retire a replaced dispatcher, then force-close leftovers. */
function retire(dispatcher) {
	Promise.resolve(dispatcher.close?.()).catch(() => {});
	const timer = setTimeout(() => {
		Promise.resolve(dispatcher.destroy?.()).catch(() => {});
	}, RETIRE_DESTROY_MS);
	timer.unref?.();
}

/* ---------------------------------------------------------- *
 * Session-scoped routing                                       *
 *                                                              *
 * DSH runs every conversation in this process; the agent loop  *
 * wraps each turn in an AsyncLocalStorage "initiator" boundary *
 * (agents.withInitiator). Reading the registry's public        *
 * currentInitiator() at dispatch time attributes an outbound   *
 * request to its session, so a per-session route table can     *
 * override the global mode for just that conversation.         *
 * ---------------------------------------------------------- */

/** Modes a per-session route accepts. No `global` entry: absence follows global. */
export const SESSION_ROUTE_MODES = ['direct', 'system', 'manual'];

/**
 * Resolve the session id of an agent-loop initiator.
 * The Agent registry keys agents by session id (`agents.get(agent.id)`), so
 * `agent.id` is the session id; `agent.session` is the documented fallback.
 * @param agent - AgentRegistry initiator (or any agent-like object).
 * @returns the session id, or null outside a boundary.
 */
export function sessionIdOf(agent) {
	const id = agent?.id ?? agent?.session?.sessionId ?? agent?.session?.id;
	return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * Validate and normalize one session route entry.
 * `manual` requires a usable proxy URL (http/https/socks5); `direct` and
 * `system` ignore it. `noProxy`/`bypassLoopback` default like the global
 * section so a bare `{ mode: 'direct' }` is a complete route.
 * @param input - candidate route ({ mode, proxy?, noProxy?, bypassLoopback? }).
 * @param defaults - { bypassLoopback? } fallbacks for omitted fields.
 * @returns normalized route.
 * @throws when the mode is unknown or the manual proxy URL is unusable.
 */
export function normalizeSessionRoute(input, defaults = {}) {
	const mode = input?.mode;
	if (!SESSION_ROUTE_MODES.includes(mode)) {
		throw new Error(`invalid session route mode "${mode}" (use direct | system | manual)`);
	}
	const noProxy = Array.isArray(input.noProxy)
		? input.noProxy.map((rule) => String(rule).trim()).filter(Boolean)
		: [];
	const bypassLoopback = input.bypassLoopback === undefined
		? (defaults.bypassLoopback ?? true)
		: Boolean(input.bypassLoopback);
	if (mode === 'manual') {
		const proxy = String(input.proxy ?? '').trim();
		try {
			normalizeProxyUrl(proxy);
		} catch (error) {
			throw new Error(`invalid session proxy URL — ${error.message}`);
		}
		return { mode, proxy, noProxy, bypassLoopback };
	}
	return { mode, noProxy, bypassLoopback };
}

/** Stable cache key for a normalized route (value identity, not object identity). */
export function sessionRouteKey(route) {
	return JSON.stringify(route);
}

/**
 * Per-session route table with JSON persistence under
 * `$DSH_HOME/dsh-proxy/session-routes.json`. Mutations are synchronous and
 * crash-safe (tmp + rename); a corrupt or missing file starts empty.
 * @param options - { dir?, logger?, bypassLoopbackDefault? } overrides (tests).
 * @returns table with set/get/list/prune/load/save and change hooks.
 */
export function createSessionRouteTable(options = {}) {
	const dir = options.dir ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-proxy');
	const file = join(dir, 'session-routes.json');
	const defaults = { bypassLoopback: options.bypassLoopbackDefault ?? true };
	const routes = new Map();
	let pruner = null;
	let changeListener = null;

	function load() {
		try {
			const data = JSON.parse(readFileSync(file, 'utf8'));
			const entries = data?.routes;
			if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
				for (const [sessionId, route] of Object.entries(entries)) {
					try {
						routes.set(String(sessionId), normalizeSessionRoute(route, defaults));
					} catch {
						// Skip entries written by a newer/older shape; keep the rest.
					}
				}
			}
		} catch {
			// Absent or corrupt file: start empty; the next save rewrites it.
		}
	}

	function save() {
		try {
			mkdirSync(dir, { recursive: true });
			const tmp = `${file}.tmp`;
			writeFileSync(tmp, `${JSON.stringify({ version: 1, routes: Object.fromEntries(routes) })}\n`);
			renameSync(tmp, file);
		} catch (error) {
			options.logger?.warn?.(`dsh-proxy: cannot persist session routes — ${error.message}`);
		}
	}

	/** Drop entries whose session no longer has a live agent (best effort). */
	function prune() {
		if (!pruner) return;
		for (const sessionId of [...routes.keys()]) {
			let alive = true;
			try {
				alive = pruner(sessionId) !== false;
			} catch {
				alive = true; // Registry hiccup must not wipe configured routes.
			}
			if (!alive) routes.delete(sessionId);
		}
	}

	return {
		/** Register the liveness probe (agents.get) used by prune(). */
		setPruner(fn) {
			pruner = typeof fn === 'function' ? fn : null;
		},
		/** Register a listener fired with the active route keys after each mutation. */
		onChange(fn) {
			changeListener = typeof fn === 'function' ? fn : null;
		},
		/** Set or clear (route === null) the override for one session. Persists. */
		set(sessionId, route) {
			if (route === null || route === undefined) routes.delete(String(sessionId));
			else routes.set(String(sessionId), normalizeSessionRoute(route, defaults));
			prune();
			save();
			changeListener?.([...routes.keys()]);
		},
		get(sessionId) {
			return routes.get(String(sessionId)) ?? null;
		},
		list() {
			return [...routes.entries()].map(([sessionId, route]) => ({ sessionId, ...route }));
		},
		size() {
			return routes.size;
		},
		prune,
		load,
		save
	};
}

/**
 * Dispatcher that picks, per request, between the session's own route
 * dispatcher and the live global-mode dispatcher. Route dispatchers are
 * cached by route value so equal routes share one connection pool;
 * `retainOnly` retires caches whose route no longer exists. Exported for
 * probes and tests.
 */
export class SessionRoutingDispatcher extends Dispatcher {
	/** Marker so hosts/probes can recognize the session-aware layer. */
	static kind = 'dsh-proxy-session';

	#resolveRoute;
	#globalDispatcher;
	#buildRoute;
	#cache = new Map();

	/**
	 * @param resolveRoute - () => normalized route | null (reads the initiator boundary).
	 * @param globalDispatcher - () => the live global-mode inner dispatcher.
	 * @param buildRoute - (route) => dispatcher for one normalized route.
	 */
	constructor({ resolveRoute, globalDispatcher, buildRoute }) {
		super();
		this.#resolveRoute = resolveRoute;
		this.#globalDispatcher = globalDispatcher;
		this.#buildRoute = buildRoute;
	}

	dispatch(options, handler) {
		let route = null;
		try {
			route = this.#resolveRoute();
		} catch {
			route = null; // A broken resolver must never break the request.
		}
		if (!route) return this.#globalDispatcher().dispatch(options, handler);
		const key = sessionRouteKey(route);
		let dispatcher = this.#cache.get(key);
		if (dispatcher === undefined) {
			dispatcher = this.#buildRoute(route);
			this.#cache.set(key, dispatcher);
		}
		return dispatcher.dispatch(options, handler);
	}

	/** Retire cached route dispatchers whose key is no longer configured. */
	retainOnly(keys) {
		for (const [key, dispatcher] of this.#cache) {
			if (!keys.includes(key)) {
				this.#cache.delete(key);
				retire(dispatcher);
			}
		}
	}

	/** Retire every cached route dispatcher (plugin disable/unload). */
	dispose() {
		const all = [...this.#cache.values()];
		this.#cache.clear();
		for (const dispatcher of all) retire(dispatcher);
	}

	close() {
		const jobs = [this.#globalDispatcher()?.close?.()];
		for (const dispatcher of this.#cache.values()) jobs.push(dispatcher.close?.());
		return Promise.allSettled(jobs).then(() => {});
	}

	destroy() {
		const jobs = [this.#globalDispatcher()?.destroy?.()];
		for (const dispatcher of this.#cache.values()) jobs.push(dispatcher.destroy?.());
		return Promise.allSettled(jobs).then(() => {});
	}
}

/**
 * Build the undici dispatcher for one normalized session route. Detection or
 * URL failures degrade to a plain direct agent (with a log line) so one bad
 * route can never break a conversation's traffic.
 * @param route - normalized session route.
 * @param logger - cordis logger (or null in tests).
 * @returns an undici dispatcher installing the route.
 */
function buildRouteDispatcher(route, logger) {
	try {
		if (route.mode === 'direct') return new Agent();
		if (route.mode === 'system') {
			const detected = detectSystemProxy();
			if (!detected || (!detected.httpProxy && !detected.httpsProxy && !detected.socksProxy)) {
				logger?.info?.('dsh-proxy: session system route has no usable system proxy — routing direct');
				return new Agent();
			}
			return buildSystemDispatcher(detected, route.bypassLoopback ?? true);
		}
		return buildDispatcher(route);
	} catch (error) {
		logger?.error?.(`dsh-proxy: session route unusable (${error.message}) — routing direct`);
		return new Agent();
	}
}

/**
 * Create the switch engine: applies resolved sections onto the global
 * dispatcher + env, restoring the pre-plugin state on disable/dispose.
 * With a session resolver installed (via {@link SwitchEngine.setSessionResolver}),
 * the global slot always carries a {@link SessionRoutingDispatcher} whose
 * inner dispatcher tracks the applied global mode, so per-session routes
 * overlay `direct`, `system` and `manual` alike.
 * @param logger - cordis logger (or null in tests).
 * @param hooks - optional { onRoutesChanged } consulted at construction.
 * @returns engine with `apply`, `restore`, `getStatus`, `setSessionResolver`
 *   and `syncSessionRoutes`.
 */
export function createEngine(logger, hooks = {}) {
	let baseline;
	let inner = null;
	let sessionRouter = null;
	const env = createEnvManager();
	let generation = 0;
	let status = null;

	function snapshot(effective, code, detected = null) {
		const manual = effective.mode === 'manual' && code === 'applied';
		const routed = code === 'applied';
		const http = manual ? effective.proxy : detected?.httpProxy ?? detected?.httpsProxy ?? detected?.socksProxy;
		const https = manual ? effective.proxy : detected?.httpsProxy ?? detected?.httpProxy ?? detected?.socksProxy;
		const socks = routed && (manual
			? normalizeProxyUrl(http).protocol === 'socks5'
			: !detected.httpProxy && !detected.httpsProxy);
		status = Object.freeze({
			selectedMode: effective.mode, generation: ++generation, code,
			route: routed ? (socks ? 'socks5' : 'http(s)') : 'baseline',
			source: manual ? 'manual' : routed ? (PROXY_ONLY_ENV_KEYS.some((key) => process.env[key]) ? 'environment' : 'macos') : 'none',
			httpEndpoint: routed ? redact(http) : null,
			httpsEndpoint: routed ? redact(https) : null,
			bypassLoopback: effective.bypassLoopback,
			noProxyCount: (detected?.noProxy ?? effective.noProxy).length
		});
	}

	function log(level, message) {
		logger?.[level]?.(message);
	}

	/** Install one inner dispatcher (or the baseline for direct mode) globally. */
	function installInner(nextInner) {
		inner = nextInner;
		setGlobalDispatcher(sessionRouter ?? nextInner);
	}

	/** Activate session-aware routing; safe to call before or after apply(). */
	function setSessionResolver(resolveSessionRoute) {
		if (sessionRouter || typeof resolveSessionRoute !== 'function') return;
		sessionRouter = new SessionRoutingDispatcher({
			resolveRoute: () => {
				try {
					return resolveSessionRoute() ?? null;
				} catch {
					return null; // A broken resolver must never break the request.
				}
			},
			globalDispatcher: () => inner ?? baseline,
			buildRoute: (route) => buildRouteDispatcher(route, logger)
		});
		hooks?.onSessionRouterCreated?.(sessionRouter);
		if (inner !== null && inner !== undefined) setGlobalDispatcher(sessionRouter);
	}

	function apply(config) {
		const effective = resolveConfig(config);
		if (baseline === undefined) baseline = getGlobalDispatcher();
		// Mirror the previous semantics: every apply starts from the baseline
		// (error branches below therefore land direct), retiring the last inner.
		if (inner !== null && inner !== baseline) {
			const retired = inner;
			inner = null;
			setGlobalDispatcher(baseline);
			retire(retired);
		}

		if (effective.mode === 'direct') {
			env.restore();
			installInner(baseline);
			snapshot(effective, 'direct');
			log('info', 'dsh-proxy: direct (mode: direct)');
			return;
		}

		if (effective.mode === 'system') {
			// Never let our own earlier env export pollute the system-proxy read.
			env.restore();
			let detected;
			try {
				detected = detectSystemProxy();
			} catch (error) {
				snapshot(effective, 'system-detection-error');
				log('error', `dsh-proxy: cannot read the system proxy, staying direct — ${error.message}`);
				return;
			}
			if (!detected || (!detected.httpProxy && !detected.httpsProxy && !detected.socksProxy)) {
				snapshot(effective, 'system-unavailable');
				log('info', 'dsh-proxy: no usable system proxy — staying direct');
				return;
			}
			let dispatcher;
			try {
				dispatcher = buildSystemDispatcher(detected, effective.bypassLoopback);
			} catch (error) {
				snapshot(effective, 'system-apply-error');
				log('error', `dsh-proxy: cannot follow the system proxy, staying direct — ${error.message}`);
				return;
			}
			installInner(dispatcher);
			snapshot(effective, 'applied', detected);
			log('info', `dsh-proxy: following system proxy (${describeSystemProxy(detected)})`);
			return;
		}

		// manual
		if (!effective.proxy) {
			env.restore();
			snapshot(effective, 'manual-missing');
			log('error', 'dsh-proxy: manual mode without a proxy URL — staying direct');
			return;
		}
		let dispatcher;
		try {
			dispatcher = buildDispatcher(effective);
		} catch (error) {
			env.restore();
			snapshot(effective, 'manual-apply-error');
			log('error', `dsh-proxy: invalid configuration, staying direct — ${error.message}`);
			return;
		}
		installInner(dispatcher);
		env.sync(effective);
		snapshot(effective, 'applied');
		const rules = effective.noProxy?.length ? `, noProxy ${effective.noProxy.length} rule(s)` : '';
		log('info', `dsh-proxy: routing global fetch via ${redact(effective.proxy)}${rules}`);
	}

	function restore() {
		if (baseline !== undefined) {
			if (getGlobalDispatcher() !== baseline) setGlobalDispatcher(baseline);
			if (inner !== null && inner !== baseline) retire(inner);
			inner = null;
		}
		if (sessionRouter) {
			sessionRouter.dispose();
			sessionRouter = null;
		}
		env.restore();
	}

	function syncSessionRoutes(keys) {
		sessionRouter?.retainOnly?.(keys);
	}

	return { apply, restore, getStatus: () => status && { ...status }, setSessionResolver, syncSessionRoutes };
}

/** Human-readable summary of a detected system proxy for the switch log. */
function describeSystemProxy(detected) {
	const url = detected.httpProxy ?? detected.httpsProxy ?? detected.socksProxy;
	const parts = [url ? redact(url) : 'direct'];
	if (detected.noProxy?.length) parts.push(`noProxy ${detected.noProxy.length} rule(s)`);
	return parts.join(', ');
}

/** Mask userinfo in a proxy URL before logging it. */
function redact(proxyUrl) {
	try {
		const url = new URL(proxyUrl);
		if (url.username || url.password) return `${url.protocol}//***@${url.host}`;
		return `${url.protocol}//${url.host}`;
	} catch {
		return '<invalid url>';
	}
}

/** Human-readable summary of one session route for text replies. */
function describeSessionRoute(route) {
	if (!route) return null;
	if (route.mode === 'manual') return `手动代理 ${redact(route.proxy)}`;
	return route.mode === 'system' ? '跟随系统' : '直连';
}

/**
 * Pure `/proxy` command handler factory (testable without cordis).
 * The command runs inside the target conversation, so `invocation.agent`
 * identifies the session whose route the operator is switching.
 * @param deps - { table, getStatus, logger }.
 * @returns async (invocation) => CommandResult.
 */
export function createProxyCommandHandler({ table, getStatus, logger } = {}) {
	return async (invocation) => {
		const sessionId = sessionIdOf(invocation?.agent);
		if (!sessionId) return { kind: 'error', text: 'dsh-proxy: 无法确定当前会话（agent 没有 id）' };
		const [sub, ...rest] = String(invocation?.rawInput ?? '').trim().split(/\s+/).filter(Boolean);
		try {
			switch (sub) {
				case undefined:
				case 'status':
				case 'help': {
					const global = getStatus?.() ?? null;
					const mine = table?.get(sessionId);
					const lines = [
						'proxy — 会话级出站代理',
						`  全局路由: ${global ? `${global.selectedMode}${global.httpEndpoint ? ` (${global.httpEndpoint})` : ''}` : '未应用'}`,
						`  本会话: ${mine ? describeSessionRoute(mine) : '跟随全局'}`,
						'  /proxy off               恢复跟随全局',
						'  /proxy direct            本会话直连',
						'  /proxy system            本会话跟随系统',
						'  /proxy manual <url>      本会话走指定代理'
					];
					return { kind: 'success', text: lines.join('\n') };
				}
				case 'off':
					table?.set(sessionId, null);
					return { kind: 'success', text: 'dsh-proxy: 本会话已恢复跟随全局路由' };
				case 'direct':
					table?.set(sessionId, { mode: 'direct' });
					return { kind: 'success', text: 'dsh-proxy: 本会话出站请求已切换为直连（仅本会话生效）' };
				case 'system':
					table?.set(sessionId, { mode: 'system' });
					return { kind: 'success', text: 'dsh-proxy: 本会话将跟随系统代理（实际路由见日志）' };
				case 'manual': {
					const url = rest.join(' ').trim();
					if (!url) return { kind: 'error', text: '用法: /proxy manual <http(s)|socks5://…>' };
					table?.set(sessionId, { mode: 'manual', proxy: url });
					return { kind: 'success', text: `dsh-proxy: 本会话出站请求将经 ${redact(url)} 转发` };
				}
				default:
					return { kind: 'error', text: `未知子命令: ${sub}\n用法: /proxy [off|direct|system|manual <url>]` };
			}
		} catch (error) {
			logger?.warn?.(`dsh-proxy: /proxy ${sub ?? ''} failed — ${error.message}`);
			return { kind: 'error', text: `dsh-proxy: ${error.message}` };
		}
	};
}

/**
 * Serve GET/POST `/api/dsh-proxy/session-routes` (Connection-authenticated).
 * GET returns the global status plus redacted per-session routes; POST body
 * `{ sessionId, route }` sets one override (`route: null` clears it).
 */
async function handleSessionRoutesRequest(request, { table, engine, logger }) {
	try {
		if (request.method === 'POST') {
			let body;
			try {
				body = await request.json();
			} catch {
				return Response.json({ error: 'invalid JSON body' }, { status: 400 });
			}
			const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
			if (!sessionId) return Response.json({ error: 'sessionId is required' }, { status: 400 });
			try {
				table.set(sessionId, body.route ?? null);
			} catch (error) {
				return Response.json({ error: error.message }, { status: 400 });
			}
		} else {
			table.prune();
		}
		return Response.json({
			global: engine.getStatus(),
			routes: table.list().map(({ sessionId, ...route }) => ({
				sessionId,
				mode: route.mode,
				proxy: route.mode === 'manual' ? redact(route.proxy) : null,
				noProxyCount: route.noProxy.length,
				bypassLoopback: route.bypassLoopback
			}))
		}, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		logger?.warn?.(`dsh-proxy: session-routes ${request.method} failed — ${error.message}`);
		return Response.json({ error: 'internal error' }, { status: 500 });
	}
}

/**
 * Cordis entry. DSH updates the volatile config reference in place when the
 * profile entry changes, then emits `loader/volatile-update` on this context.
 * @param ctx - cordis context.
 * @param config - entry config resolved through {@link Config}.
 */
export function apply(ctx, config = {}) {
	const table = createSessionRouteTable({ logger: ctx?.logger });
	table.load();
	const engine = createEngine(ctx?.logger);
	table.onChange((keys) => engine.syncSessionRoutes(keys));

	const settings = typeof config?.get === 'function' ? config : Config(config ?? {});

	engine.apply(settings.get());
	ctx.on?.('loader/volatile-update', () => engine.apply(settings.get()));

	ctx.inject?.(['settings'], (settingsCtx) => {
		settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber));
	});

	// Session-scoped routing activates only with the agent registry present:
	// without it no request can be attributed to a conversation, and the
	// global dispatcher slot must keep its plain (probe-recognizable) shape.
	ctx.inject?.(['agents'], (agentsCtx) => {
		const agents = agentsCtx.get?.('agents');
		if (!agents) return;
		table.setPruner((sessionId) => {
			try {
				return agents.get?.(sessionId) !== undefined;
			} catch {
				return true; // Registry hiccup must not wipe configured routes.
			}
		});
		table.prune();
		table.save();
		// Attribute each outbound request to its conversation through the
		// agent loop's initiator boundary; outside a boundary the global
		// mode applies untouched.
		engine.setSessionResolver(() => {
			let agent;
			try {
				agent = agents.currentInitiator?.();
			} catch {
				return null; // Registry disposed or between generations.
			}
			const sessionId = sessionIdOf(agent);
			return sessionId ? table.get(sessionId) : null;
		});
	});

	// `/proxy` runs inside a conversation and switches that conversation only.
	ctx.inject?.(['commands'], (commandsCtx) => {
		const commands = commandsCtx.get?.('commands');
		if (!commands) return;
		commandsCtx.effect?.(
			() => commands.register?.({
				name: 'proxy',
				description: '网络代理：查看或覆盖本会话的出站路由',
				input: { hint: '[off|direct|system|manual <proxy-url>]' },
				handler: createProxyCommandHandler({ table, getStatus: () => engine.getStatus(), logger: ctx?.logger })
			}),
			'dsh-proxy: /proxy command'
		);
	});

	// Optional public Fetch registry: the host's /api carrier owns admission
	// (Host/Origin + browser auth), lifecycle and routing. No private API/RPC shim.
	ctx.inject?.(['connection'], (connectionCtx) => {
		const fetchApi = connectionCtx.connection?.fetch;
		fetchApi?.register?.({
			path: '/api/dsh-proxy/status', methods: ['GET'], requestBody: 'buffered',
			fetch: () => Response.json(engine.getStatus(), { headers: { 'cache-control': 'no-store' } })
		});
		fetchApi?.register?.({
			path: '/api/dsh-proxy/session-routes', methods: ['GET', 'POST'], requestBody: 'buffered',
			fetch: (request) => handleSessionRoutesRequest(request, { table, engine, logger: ctx?.logger })
		});
	});
	ctx.on?.('dispose', () => engine.restore());
}
