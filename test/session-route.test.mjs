import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getGlobalDispatcher } from 'undici';

import {
	SESSION_ROUTE_MODES,
	Config,
	sessionIdOf,
	normalizeSessionRoute,
	sessionRouteKey,
	createSessionRouteTable,
	createProxyCommandHandler,
	createEngine,
	SessionRoutingDispatcher
} from '../lib/index.js';

test('Config schema declares the named proxy list for the session switcher', () => {
	assert.ok(Config.dict.proxies, 'schema declares the proxies list');
	assert.match(String(Config), /proxies\?: \{ name\?: string, url\?: string \}\[\]/, 'profile entries may carry { name, url } items');
});

/* ---------------------------------------------------------------- helpers */

function listen(server) {
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function close(server) {
	return new Promise((resolve) => server.close(() => resolve()));
}

/** Plain origin server that echoes how the request reached it. */
async function startOrigin() {
	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ via: 'origin', path: req.url }));
	});
	await listen(server);
	return { server, url: `http://127.0.0.1:${server.address().port}` };
}

/** Minimal forwarding HTTP proxy that records every absolute-form request.
 * Hop-by-hop headers (connection etc.) are NOT forwarded: echoing a client's
 * `connection: keep-alive` into a keep-alive agent can stall the upstream
 * request pipeline (RFC 7230 §5.3). */
async function startHttpProxy() {
	const seen = [];
	const server = http.createServer((req, res) => {
		seen.push(req.url);
		const target = new URL(req.url);
		const upstream = http.request(
			{
				hostname: target.hostname,
				port: target.port,
				path: target.pathname + target.search,
				method: req.method,
				headers: { host: target.host },
				agent: false
			},
			(up) => {
				res.writeHead(up.statusCode, up.headers);
				up.pipe(res);
			}
		);
		upstream.on('error', () => {
			if (!res.headersSent) res.writeHead(502);
			res.end();
		});
		upstream.end();
	});
	await listen(server);
	return { server, seen, url: `http://127.0.0.1:${server.address().port}` };
}

/** Dispatcher double that records which layer a request selected. */
function spyDispatcher(tag, calls) {
	const dispatcher = {
		closed: false,
		dispatch(options) {
			calls.push(tag);
			return options; // Any truthy value; the caller never drives it further.
		},
		async close() {
			dispatcher.closed = true;
		},
		async destroy() {
			dispatcher.closed = true;
		}
	};
	return dispatcher;
}

function tempTableDir(t) {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-proxy-session-'));
	return dir;
}

/* ------------------------------------------------------ sessionIdOf */

test('sessionIdOf prefers agent.id and falls back through the session face', () => {
	assert.equal(sessionIdOf({ id: 's-1' }), 's-1');
	assert.equal(sessionIdOf({ session: { sessionId: 's-2' } }), 's-2');
	assert.equal(sessionIdOf({ session: { id: 's-3' } }), 's-3');
	assert.equal(sessionIdOf({ id: '' }), null);
	assert.equal(sessionIdOf({}), null);
	assert.equal(sessionIdOf(undefined), null);
	assert.equal(sessionIdOf(null), null);
});

/* ---------------------------------------------- normalizeSessionRoute */

test('normalizeSessionRoute validates modes, manual URLs and defaults', () => {
	assert.deepEqual(normalizeSessionRoute({ mode: 'direct' }), { mode: 'direct', noProxy: [], bypassLoopback: true });
	assert.deepEqual(
		normalizeSessionRoute({ mode: 'manual', proxy: ' http://127.0.0.1:8080 ', noProxy: [' a ', ''] }),
		{ mode: 'manual', proxy: 'http://127.0.0.1:8080', noProxy: ['a'], bypassLoopback: true }
	);
	assert.equal(
		normalizeSessionRoute({ mode: 'manual', proxy: 'socks5://u:p@127.0.0.1:1080' }, { bypassLoopback: false }).bypassLoopback,
		false,
		'defaults fill omitted bypassLoopback'
	);
	assert.deepEqual(normalizeSessionRoute({ mode: 'system', bypassLoopback: false }), {
		mode: 'system', noProxy: [], bypassLoopback: false
	});
	assert.throws(() => normalizeSessionRoute({ mode: 'follow' }), /invalid session route mode/);
	assert.throws(() => normalizeSessionRoute({}), /invalid session route mode/);
	assert.throws(() => normalizeSessionRoute({ mode: 'manual' }), /invalid session proxy URL/);
	assert.throws(() => normalizeSessionRoute({ mode: 'manual', proxy: 'ftp://x' }), /unsupported proxy protocol/);
	assert.deepEqual(SESSION_ROUTE_MODES, ['direct', 'system', 'manual']);
	assert.equal(
		sessionRouteKey({ mode: 'direct', noProxy: [], bypassLoopback: true }),
		JSON.stringify({ mode: 'direct', noProxy: [], bypassLoopback: true })
	);
});

/* -------------------------------------------------- session route table */

test('route table sets, lists, removes and persists across reload', (t) => {
	const dir = tempTableDir(t);

	const table = createSessionRouteTable({ dir });
	assert.equal(table.size(), 0);
	table.set('s-1', { mode: 'manual', proxy: 'http://127.0.0.1:8080', noProxy: ['a.internal'] });
	table.set('s-2', { mode: 'direct' });
	assert.equal(table.size(), 2);
	assert.equal(table.get('s-1').mode, 'manual');
	assert.equal(table.get('s-2').mode, 'direct');

	const persisted = JSON.parse(readFileSync(join(dir, 'session-routes.json'), 'utf8'));
	assert.equal(persisted.version, 1);
	assert.deepEqual(Object.keys(persisted.routes).sort(), ['s-1', 's-2']);

	const reloaded = createSessionRouteTable({ dir });
	reloaded.load();
	assert.deepEqual(reloaded.list(), table.list());
	assert.equal(reloaded.get('s-1').noProxy[0], 'a.internal');

	reloaded.set('s-1', null);
	assert.equal(reloaded.get('s-1'), null);
	assert.equal(reloaded.size(), 1);
	const afterRemove = createSessionRouteTable({ dir });
	afterRemove.load();
	assert.deepEqual(afterRemove.list().map((r) => r.sessionId), ['s-2']);
});

test('route table skips corrupt files and invalid entries', (t) => {
	const dir = tempTableDir(t);
	writeFileSync(join(dir, 'session-routes.json'), '{ not json', 'utf8');
	const corrupt = createSessionRouteTable({ dir });
	corrupt.load();
	assert.equal(corrupt.size(), 0);

	writeFileSync(
		join(dir, 'session-routes.json'),
		JSON.stringify({
			version: 1,
			routes: { good: { mode: 'direct' }, bad: { mode: 'nonsense' }, ugly: { mode: 'manual', proxy: 'nope' } }
		}),
		'utf8'
	);
	const mixed = createSessionRouteTable({ dir });
	mixed.load();
	assert.deepEqual(mixed.list().map((r) => r.sessionId), ['good']);
});

test('route table prunes through the registered liveness probe', (t) => {
	const table = createSessionRouteTable({ dir: tempTableDir(t) });
	// Mirror the real sequence: routes are configured first (via /proxy or
	// the endpoint), the liveness probe arrives when the agents service mounts.
	table.set('keep', { mode: 'direct' });
	table.set('gone', { mode: 'direct' });
	const alive = new Set(['keep']);
	table.setPruner((sessionId) => alive.has(sessionId));
	assert.equal(table.size(), 2);
	table.prune();
	assert.deepEqual(table.list().map((r) => r.sessionId), ['keep']);
	// A throwing pruner must not wipe routes.
	table.setPruner(() => {
		throw new Error('registry hiccup');
	});
	table.prune();
	assert.equal(table.size(), 1);
});

/* -------------------------------------------- SessionRoutingDispatcher */

test('SessionRoutingDispatcher selects per resolver and caches by route value', (t) => {
	const calls = [];
	const globalInner = spyDispatcher('global', calls);
	const built = [];
	let currentRoute = null;
	const router = new SessionRoutingDispatcher({
		resolveRoute: () => currentRoute,
		globalDispatcher: () => globalInner,
		buildRoute: (route) => {
			const dispatcher = spyDispatcher(`route:${route.mode}:${route.noProxy.join(',')}`, calls);
			built.push(dispatcher);
			return dispatcher;
		}
	});
	t.after(() => router.dispose());

	// No route → global inner.
	router.dispatch({}, null);
	assert.deepEqual(calls, ['global']);

	// A route builds exactly one dispatcher, cached across requests.
	currentRoute = { mode: 'direct', noProxy: [], bypassLoopback: true };
	router.dispatch({}, null);
	router.dispatch({}, null);
	assert.equal(built.length, 1);
	assert.deepEqual(calls, ['global', 'route:direct:', 'route:direct:']);

	// A value-changed route builds another dispatcher; the old one survives
	// until retainOnly drops its key.
	currentRoute = { mode: 'direct', noProxy: ['a'], bypassLoopback: true };
	router.dispatch({}, null);
	assert.equal(built.length, 2);
	const dropped = built[0];
	router.retainOnly([sessionRouteKey(currentRoute)]);
	assert.equal(dropped.closed, true, 'retired route dispatcher is closed');
	assert.equal(built[1].closed, false);

	// A throwing resolver falls back to the global inner.
	const failing = new SessionRoutingDispatcher({
		resolveRoute: () => {
			throw new Error('boom');
		},
		globalDispatcher: () => globalInner,
		buildRoute: () => spyDispatcher('never', calls)
	});
	t.after(() => failing.dispose());
	failing.dispatch({}, null);
	assert.equal(calls.at(-1), 'global');
});

/* --------------------------------------------------- engine integration */

test('engine installs the session-aware router and routes per resolver', async (t) => {
	const before = getGlobalDispatcher();
	const origin = await startOrigin();
	const proxy = await startHttpProxy();
	const table = createSessionRouteTable({ dir: tempTableDir(t) });
	const engine = createEngine(null);
	engine.setSessionResolver(() => table.get('s-proxied'));
	t.after(async () => {
		engine.restore();
		await close(origin.server);
		await close(proxy.server);
	});

	await engine.apply({ mode: 'direct' });
	assert.notEqual(getGlobalDispatcher(), before, 'global slot now carries the session router');

	// Global mode direct: a session without an override reaches the origin directly…
	const directBody = await fetch(`${origin.url}/direct`).then((r) => r.json());
	assert.equal(directBody.via, 'origin');
	assert.equal(proxy.seen.length, 0);

	// …while the routed session goes through its per-session proxy. The
	// loopback origin requires bypassLoopback: false — matching the documented
	// default that loopback traffic stays direct.
	table.set('s-proxied', { mode: 'manual', proxy: proxy.url, bypassLoopback: false });
	const proxiedBody = await fetch(`${origin.url}/proxied`).then((r) => r.json());
	assert.equal(proxiedBody.via, 'origin');
	assert.equal(proxy.seen.at(-1), `${origin.url}/proxied`);

	// Clearing the override returns the session to the global route.
	table.set('s-proxied', null);
	const cleared = await fetch(`${origin.url}/cleared`).then((r) => r.json());
	assert.equal(cleared.via, 'origin');
	assert.equal(proxy.seen.length, 1, 'cleared session no longer proxies');
});

test('engine without a session resolver keeps the plain dispatcher shape', (t) => {
	const before = getGlobalDispatcher();
	const engine = createEngine(null);
	t.after(() => engine.restore());
	engine.apply({ mode: 'direct' });
	assert.equal(getGlobalDispatcher(), before, 'direct mode restores the baseline dispatcher');
});

/* -------------------------------------------------- /proxy command handler */

test('proxy command handler switches, reports and clears the session route', async (t) => {
	const table = createSessionRouteTable({ dir: tempTableDir(t) });
	let status = { selectedMode: 'direct', httpEndpoint: null };
	const handler = createProxyCommandHandler({ table, getStatus: () => status });
	const invocation = (rawInput, agent = { id: 's-9' }) => ({ rawInput, agent });

	const none = await handler(invocation(''));
	assert.equal(none.kind, 'success');
	assert.match(none.text, /跟随全局/);

	const manual = await handler(invocation('manual http://user:secret@127.0.0.1:8080'));
	assert.equal(manual.kind, 'success');
	assert.match(manual.text, /\*\*\*@127\.0\.0\.1:8080/);
	assert.equal(table.get('s-9').mode, 'manual');
	assert.doesNotMatch(manual.text, /secret/);

	const report = await handler(invocation('status'));
	assert.match(report.text, /手动代理 http:\/\/\*\*\*@127\.0\.0\.1:8080/);

	const off = await handler(invocation('off'));
	assert.equal(off.kind, 'success');
	assert.equal(table.get('s-9'), null);

	const direct = await handler(invocation('direct'));
	assert.equal(direct.kind, 'success');
	assert.equal(table.get('s-9').mode, 'direct');

	assert.equal((await handler(invocation('bogus'))).kind, 'error');
	assert.equal((await handler(invocation('manual'))).kind, 'error', 'manual without a URL is a usage error');
	assert.equal((await handler({ rawInput: 'direct', agent: {} })).kind, 'error', 'no agent id → error');

	status = null;
	const reportWithoutStatus = await handler(invocation(''));
	assert.match(reportWithoutStatus.text, /未应用/);
});
