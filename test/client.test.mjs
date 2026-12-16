import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');

function mountClient(react = { createElement: (...args) => args }, extras = {}) {
	let registration;
	const context = {
		window: { __ModuleLoader__: { load: (module) => { registration = module; } } },
		URL,
		document: {
			querySelector: () => null,
			createElement: () => ({ dataset: {} }),
			head: { appendChild: () => {} }
		},
		...extras
	};
	runInNewContext(source, context);
	return registration.factory((id) => {
		if (id === 'react') return react;
		if (id === '@deepseek-ai/dsh-client-ui-primitives') return {
			Menu: () => {}, Tooltip: () => {}, IconChevronDownOutlineRegular: () => {}, IconGlobeOutlineRegular: () => {}
		};
		assert.fail(`unexpected browser import: ${id}`);
	});
}

test('Web client is discoverable by the DSH module loader', () => {
	assert.equal(pkg.exports['./client'], './lib/client.js');
	assert.equal(pkg.dsh.client.platform, 'web');
	assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'));
	assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives'));
	assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'));
	assert.ok(pkg.files.includes('lib'));
});

test('client registers a standalone settings section backed by the existing namespace', () => {
	const client = mountClient();
	assert.deepEqual(Array.from(client.inject), ['slots', 'locale', 'configForms']);
	let bound;
	const rows = new Map();
	const scope = { getSnapshot: () => ({ status: 'ready', value: { mode: 'direct' } }) };
	const ctx = {
		effect: (callback) => callback(),
		locale: { register: () => () => {}, bind: () => (key) => key },
		configForms: { get: (entryId) => { bound = entryId; return scope; } },
		slots: {
			inject: (name, callback) => { assert.ok(['settings.section', 'sidebar.footer.action', 'conversation.input.left'].includes(name)); callback(); },
			register: (options, component) => { rows.set(options.name, { options, component }); }
		}
	};
	client.apply(ctx);
	assert.equal(bound, 'dsh-proxy');
	const section = rows.get('settings.section');
	assert.equal(section.options.id, 'dsh-proxy');
	assert.equal(typeof section.options.label, 'function', 'section nav entry carries a label');
	assert.equal(section.options.label(), 'quickLabel');
	assert.equal(section.options.inject().scope, scope);
	assert.equal(rows.get('sidebar.footer.action').options.id, 'dsh-proxy-status');
	assert.equal(rows.get('sidebar.footer.action').options.inject().scope, scope);
	assert.equal(typeof rows.get('sidebar.footer.action').component, 'function');
	const sessionSeat = rows.get('conversation.input.left');
	assert.equal(sessionSeat.options.id, 'dsh-proxy-session');
	const sessionProps = sessionSeat.options.inject('sess-42');
	assert.equal(sessionProps.sessionId, 'sess-42');
	assert.equal(typeof sessionProps.t, 'function');
	assert.equal(sessionProps.scope, scope);
	assert.equal(typeof sessionSeat.component, 'function');
});

test('proxy mode uses the DSH menu primitive with no Apply button', () => {
	assert.match(source, /React\.createElement\(Menu, \{/);
	assert.match(source, /React\.createElement\(IconChevronDownOutlineRegular/);
	assert.match(source, /onSelect: \(mode\) => \{ setOpen\(false\); changeMode\(mode\); \}/);
	assert.doesNotMatch(source, /React\.createElement\('select'|dshProxyApply|type: 'submit'/);
});

function quickHarness(initial, locale) {
	let snapshot = initial;
	let changed = () => {};
	const calls = [];
	const pending = [];
	const scope = {
		getSnapshot: () => snapshot,
		subscribe: (listener) => { changed = listener; return () => { changed = () => {}; }; },
		mutate: (ops, revision) => {
			calls.push({ ops, revision });
			return new Promise((resolve) => pending.push(resolve));
		}
	};
	// Per-component hook stores: the sidebar quick and the settings row mount
	// alternately, and useState slots must not bleed across them.
	const stores = { quick: { states: [], cursor: 0 }, row: { states: [], cursor: 0 } };
	let active = stores.quick;
	const effects = [];
	const react = {
		createElement: (type, props, ...children) => {
			assert.notEqual(type, undefined, 'DSH UI primitive must be exported');
			return { type, props: { ...props, children } };
		},
		useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
		useCallback: (fn) => fn,
		useState: (initialState) => {
			const index = active.cursor++;
			if (!(index in active.states)) states_init(active, index, initialState);
			return [active.states[index], (next) => { active.states[index] = typeof next === 'function' ? next(active.states[index]) : next; }];
		},
		useRef: (initialValue) => { const index = active.cursor++; return active.states[index] ??= { current: initialValue }; },
		useEffect: (effect) => { effects.push(effect); }
	};
	function states_init(store, index, initialState) {
		store.states[index] = typeof initialState === 'function' ? initialState() : initialState;
	}
	const client = mountClient(react);
	let quick;
	let row;
	let copy;
	const t = (key, vars) => {
		if (!locale) return vars?.endpoint ? `${key}: ${vars.endpoint}` : key;
		const text = copy[locale][key] ?? key;
		return text.replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
	};
	client.apply({
		effect: (callback) => callback(),
		locale: { register: (_name, value) => { copy = value; return () => {}; }, bind: () => t },
		configForms: { get: () => scope },
		slots: { inject: (_name, fn) => fn(), register: (options, component) => {
			if (options.name === 'sidebar.footer.action') quick = component;
			if (options.name === 'settings.section') row = component;
		} }
	});
	const render = (wide = true) => { active = stores.quick; active.cursor = 0; return quick({ scope, t, wide }); };
	const renderRow = () => { active = stores.row; active.cursor = 0; return row({ scope, t }); };
	const walk = (tree, predicate) => {
		if (!tree || typeof tree !== 'object') return null;
		if (predicate(tree)) return tree;
		for (const child of tree.props?.children ?? []) {
			const found = walk(child, predicate);
			if (found) return found;
		}
		return walk(tree.props?.anchor, predicate);
	};
	return {
		render, renderRow, walk, calls, pending, effects, scope,
		set: (next) => { snapshot = next; changed(); },
		statusHarness: (readStatus) => {
			const component = walk(renderRow(), (node) => node.type?.name === 'RouteStatus').type;
			stores.row.states.length = 0; effects.length = 0;
			return (revision = 1) => { active = stores.row; active.cursor = 0; return component({ readStatus, revision, t }); };
		}
	};
}

test('both Web slots render with the primitives exported by DSH 0.1.7', () => {
	const h = quickHarness(snapshot('direct'));
	assert.equal(h.render().props.className, 'dshProxyQuick');
	assert.equal(h.renderRow().props.className, 'dshProxyRow');
});

function snapshot(mode, proxy = '', revision = 1, writable = true) {
	return { status: 'ready', value: { mode, proxy }, user: { mode }, revision, writable };
}

test('quick action keeps mode in tooltip but displays only icon at every sidebar width', () => {
	const h = quickHarness(snapshot('manual', 'socks5://user:secret@127.0.0.1:1080'));
	let tree = h.render();
	const anchor = h.walk(tree, (node) => node.props?.className === 'dshProxyQuickButton');
	assert.match(anchor.props['aria-label'], /manualEndpoint: socks5:\/\/\*\*\*@127\.0\.0\.1:1080/);
	assert.doesNotMatch(anchor.props['aria-label'], /user|secret/);
	assert.equal(tree.props['data-mode'], 'manual');
	assert.equal(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickState'), null);
	assert.equal(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickText'), null);
	assert.ok(h.walk(anchor, (node) => node.props?.className === 'dshProxyQuickIcon'));
	tree = h.render(false);
	assert.equal(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickState'), null);
	assert.ok(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickIcon'));
	h.set(snapshot('system', '', 2));
	tree = h.render();
	assert.match(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickButton').props['aria-label'], /systemUnknown/);
	assert.equal(tree.props['data-mode'], 'system');
});

test('quick switch fences writes and leaves the actual mode unchanged on conflict', async () => {
	const h = quickHarness(snapshot('direct'));
	let tree = h.render();
	const menu = h.walk(tree, (node) => node.props?.items?.length === 3);
	const first = menu.props.onSelect('system');
	assert.equal(h.calls.length, 1);
	assert.equal(h.calls[0].revision, 1);
	assert.deepEqual(Array.from(h.calls[0].ops, (op) => op.path[0]), ['mode']);
	menu.props.onSelect('manual');
	assert.equal(h.calls.length, 1);
	h.set(snapshot('direct', '', 2));
	h.pending.shift()();
	await first;
	tree = h.render();
	assert.equal(tree.props['data-mode'], 'direct');
	assert.ok(h.walk(tree, (node) => node.props?.role === 'alert'));
});

test('quick switch declines unconfigured manual mode and handles read-only state', () => {
	const h = quickHarness(snapshot('direct'));
	let tree = h.render();
	let menu = h.walk(tree, (node) => node.props?.items?.length === 3);
	menu.props.onSelect('manual');
	assert.equal(h.calls.length, 0);
	assert.ok(h.walk(h.render(), (node) => node.props?.role === 'alert'));
	h.set(snapshot('direct', '', 2, false));
	tree = h.render();
	menu = h.walk(tree, (node) => node.props?.items?.length === 3);
	assert.equal(h.walk(tree, (node) => node.props?.className === 'dshProxyQuickButton').props.disabled, false);
	menu.props.onSelect('system');
	assert.equal(h.calls.length, 0);
	assert.ok(h.walk(h.render(), (node) => node.props?.role === 'alert'));
});

test('quick action centres itself in the sidebar footer row', () => {
	// The footer row is `align-items:normal`, so a registrant lines up with its
	// siblings only by centring itself. Sibling triggers are 36px tall with a
	// 16px icon in the wide column and 18px in the rail.
	assert.match(source, /\.dshProxyQuick\{[^}]*align-self:center[^}]*\}/);
	assert.doesNotMatch(source, /\.dshProxyQuick\{[^}]*margin:8px/);
	assert.match(source, /IconGlobeOutlineRegular, \{ size: wide \? 16 : 18 \}/);
});

test('manual edits save on blur and invalid URLs cannot be committed', () => {
	assert.match(source, /onBlur: commitManual/);
	assert.match(source, /!proxyValid\(draft\.proxy\.trim\(\)\)\) return/);
	assert.match(source, /await scope\.mutate\(/);
});

test('COPY stays bilingual and honest: coverage, immediate effect, loopback, logs for system', () => {
	let copy = null;
	mountClient().apply({
		effect: (callback) => callback(),
		locale: { register: (_name, value) => { copy = value; return () => {}; }, bind: () => (key) => key },
		configForms: { get: () => ({ getSnapshot: () => ({ status: 'ready', value: { mode: 'direct' } }) }) },
		slots: { inject: () => {}, register: () => {} }
	});
	assert.ok(copy && copy.zh && copy.en);
	assert.deepEqual(Object.keys(copy.zh).sort(), Object.keys(copy.en).sort());
	for (const locale of ['zh', 'en']) {
		assert.match(copy[locale].description, /127\.0\.0\.1/, `${locale} description mentions loopback`);
	}
	assert.match(copy.zh.description, /保存即生效/);
	assert.match(copy.zh.description, /默认直连/);
	assert.match(copy.en.description, /no restart/i);
	assert.match(copy.en.description, /direct by default/i);
	// systemUnknown keeps deferring to DSH logs — no live-status claim.
	assert.match(copy.zh.systemUnknown, /以 DSH 日志为准/);
	assert.match(copy.en.systemUnknown, /DSH logs/);
});


test('route status translates every host code using registered Chinese and English COPY', async () => {
	const labels = {
		direct: ['已恢复原始 dispatcher', 'original dispatcher restored'],
		applied: ['已应用', 'applied'],
		'system-unavailable': ['无可用系统代理', 'no usable system proxy'],
		'system-detection-error': ['系统代理读取失败', 'system proxy detection failed'],
		'system-apply-error': ['系统代理应用失败', 'system proxy apply failed'],
		'manual-missing': ['缺少代理地址', 'missing proxy URL'],
		'manual-apply-error': ['配置无效', 'invalid configuration']
	};
	// Keep the fixtures exhaustive when the host adds another snapshot code.
	const host = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	const hostCodes = [...new Set(Array.from(host.matchAll(/snapshot\(effective, '([^']+)'/g), (match) => match[1]))];
	assert.deepEqual(hostCodes.sort(), Object.keys(labels).sort());
	for (const [index, locale] of ['zh', 'en'].entries()) {
		for (const [code, expected] of Object.entries(labels)) {
			const h = quickHarness(snapshot('direct'), locale);
			const render = h.statusHarness(async () => ({ ok: true, value: {
				selectedMode: code.startsWith('manual') ? 'manual' : code === 'direct' ? 'direct' : 'system',
				source: 'none', generation: 1, code, route: 'baseline', noProxyCount: 0, bypassLoopback: true
			} }));
			await h.walk(render(), (node) => node.type === 'button').props.onClick();
			const summary = render().props.children[1].props.children[0];
			assert.ok(summary.endsWith(` · ${expected[index]}`), `${locale}: ${code}: ${summary}`);
			assert.doesNotMatch(summary, /code_/);
		}
	}
});

test('unknown or missing host codes use safe localized fallback, never raw host data', async () => {	for (const [locale, expected] of [['zh', '未知路由状态'], ['en', 'unknown route status']]) {
		for (const code of ['future-error', 'https://user:secret@host/error', '__proto__', null, undefined, 42]) {
			const h = quickHarness(snapshot('direct'), locale);
			const render = h.statusHarness(async () => ({ ok: true, value: {
				selectedMode: 'direct', source: 'none', generation: 1, code,
				route: 'baseline', noProxyCount: 0, bypassLoopback: true
			} }));
			await h.walk(render(), (node) => node.type === 'button').props.onClick();
			const tree = render();
			assert.ok(tree.props.children[1].props.children[0].endsWith(` · ${expected}`));
			assert.doesNotMatch(JSON.stringify(tree), /code_|future-error|secret|__proto__/);
		}
	}
});

test('route status drops stale replies, handles unavailable transport, and fences unmount', async () => {
	const h = quickHarness(snapshot('direct'));
	const pending = [];
	const render = h.statusHarness(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
	let tree = render();
	const refresh = () => h.walk(tree, (node) => node.type === 'button').props.onClick();
	const first = refresh();
	const second = refresh();
	pending[1].resolve({ ok: true, value: { selectedMode: 'system', source: 'environment', generation: 2, code: 'applied', route: 'http(s)', httpEndpoint: 'http://new:8', httpsEndpoint: 'http://new:9', noProxyCount: 0, bypassLoopback: true } });
	await second;
	pending[0].resolve({ ok: true, value: { generation: 1, httpEndpoint: 'http://stale:8' } });
	await first;
	tree = render();
	assert.match(JSON.stringify(tree), /http:\/\/new:8/);
	assert.doesNotMatch(JSON.stringify(tree), /stale/);
	const failed = refresh();
	pending[2].reject(new Error('sensitive transport URL'));
	await failed;
	tree = render();
	assert.match(JSON.stringify(tree), /routeUnavailable/);
	assert.doesNotMatch(JSON.stringify(tree), /sensitive/);
	const cleanup = h.effects.at(-1)();
	cleanup();
	pending[3].resolve({ ok: true, value: { httpEndpoint: 'http://after-unmount:9' } });
	await Promise.resolve();
	assert.doesNotMatch(JSON.stringify(render()), /after-unmount/);
	assert.equal(h.calls.length, 0, 'reading status never writes config');
});


/* ------------------------------------------------ session seat: proxy list */

function sessionHarness({ settings, info = null } = {}) {
	const calls = [];
	const effects = [];
	const states = [];
	let cursor = 0;
	let response = info === null ? { ok: false } : { ok: true, json: async () => info };
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
		useState: (init) => {
			const index = cursor++;
			if (!(index in states)) states[index] = typeof init === 'function' ? init() : init;
			return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
		},
		useCallback: (fn) => fn,
		useRef: (initialValue) => { const index = cursor++; return states[index] ??= { current: initialValue }; },
		useEffect: (effect) => { effects.push(effect); },
		useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot()
	};
	const scope = {
		getSnapshot: () => ({ status: 'ready', value: settings ?? {}, user: {}, revision: 1, writable: true }),
		subscribe: () => () => {}
	};
	const client = mountClient(react, {
		fetch: async (url, init) => { calls.push({ url, init }); return response; },
		AbortSignal: { timeout: () => undefined }
	});
	let seat;
	client.apply({
		effect: (callback) => callback(),
		locale: { register: () => () => {}, bind: () => (key) => key },
		configForms: { get: () => scope },
		slots: { inject: (_name, fn) => fn(), register: (options, component) => { if (options.id === 'dsh-proxy-session') seat = component; } }
	});
	const render = () => { cursor = 0; return seat({ sessionId: 's-1', t: (key) => key, scope }); };
	const flush = async () => {
		for (const effect of effects.splice(0)) effect();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	const menu = (tree) => {
		const walk = (node) => {
			if (!node || typeof node !== 'object') return null;
			if (Array.isArray(node.props?.items)) return node;
			for (const child of node.props?.children ?? []) {
				const found = walk(child);
				if (found) return found;
			}
			return walk(node.props?.anchor);
		};
		const found = walk(tree);
		assert.ok(found, 'session menu node found');
		return found;
	};
	return { render, flush, calls, menu, setResponse: (value) => { response = value; } };
}

test('session seat builds its menu from the settings proxy list', async () => {
	const h = sessionHarness({
		settings: { mode: 'direct', proxies: [{ name: '公司代理', url: 'http://user:secret@a:1' }, { name: '', url: 'socks5://b:2' }] },
		info: { global: { selectedMode: 'direct' }, routes: [] }
	});
	h.render(); // mounts the seat and schedules the route fetch
	await h.flush();
	const menu = h.menu(h.render());
	assert.deepEqual(Array.from(menu.props.items, (item) => item.id), ['follow', 'direct', 'url:http://user:secret@a:1', 'url:socks5://b:2']);
	assert.equal(menu.props.items[2].label, '公司代理');
	assert.equal(menu.props.items[3].label, 'socks5://b:2', 'unnamed entries show the redacted endpoint');
	// Visible labels never carry credentials; ids intentionally keep the real
	// URL so the POST can reference it.
	assert.doesNotMatch(JSON.stringify(Array.from(menu.props.items, (item) => item.label)), /secret/);
	assert.equal(menu.props.selectedId, 'follow');

	// Picking a named proxy posts its real URL, never the redacted form.
	h.setResponse({ ok: true, json: async () => ({ global: { selectedMode: 'direct' }, routes: [{ sessionId: 's-1', mode: 'manual', proxy: 'socks5://b:2' }] }) });
	await menu.props.onSelect('url:socks5://b:2');
	assert.equal(h.calls.length, 2, 'GET on mount + POST on pick');
	assert.equal(h.calls[1].init.method, 'POST');
	assert.deepEqual(JSON.parse(h.calls[1].init.body), { sessionId: 's-1', route: { mode: 'manual', proxy: 'socks5://b:2' } });
	const tree = h.render();
	assert.equal(tree.props['data-session'], 'on');
	assert.equal(h.menu(tree).props.selectedId, 'url:socks5://b:2');
});

test('session seat keeps an out-of-list override visible and empty lists non-selectable', async () => {
	const h = sessionHarness({
		settings: { mode: 'direct' },
		info: { global: { selectedMode: 'direct' }, routes: [{ sessionId: 's-1', mode: 'manual', proxy: 'http://***@custom:9' }] }
	});
	h.render(); // mounts the seat and schedules the route fetch
	await h.flush();
	const menu = h.menu(h.render());
	assert.deepEqual(Array.from(menu.props.items, (item) => item.id), ['follow', 'direct', 'empty', 'url:http://***@custom:9']);
	assert.equal(menu.props.items[2].disabled, true, 'the empty-list hint is not selectable');
	assert.match(menu.props.items[3].label, /sessionCustom/);
	// Re-picking the current route is a no-op (no extra POST).
	await menu.props.onSelect('url:http://***@custom:9');
	assert.equal(h.calls.length, 1, 'GET only');
});


test('the proxy list renders as a table control with an empty state', () => {
	const populated = quickHarness({
		status: 'ready', value: { mode: 'direct', proxies: [{ name: 'a', url: 'http://a:1' }, { name: '', url: 'socks5://b:2' }] },
		user: {}, revision: 1, writable: true
	});
	const tree = populated.renderRow();
	const table = populated.walk(tree, (node) => node.props?.className === 'dshProxyTable');
	assert.ok(table, 'table control rendered');
	assert.equal(table.props.role, 'table');
	assert.ok(populated.walk(tree, (node) => node.props?.className === 'dshProxyTableHead'), 'header row present');
	const rowCount = JSON.stringify(tree).split('"dshProxyTableRow"').length - 1;
	assert.equal(rowCount, 2, 'one grid row per configured proxy');

	const empty = quickHarness({ status: 'ready', value: { mode: 'direct' }, user: {}, revision: 1, writable: true });
	const emptyTree = empty.renderRow();
	assert.ok(empty.walk(emptyTree, (node) => node.props?.className === 'dshProxyTableEmpty'), 'empty state hint rendered');
	assert.doesNotMatch(JSON.stringify(emptyTree), /dshProxyTableRow"/, 'no data rows when the list is empty');
});
