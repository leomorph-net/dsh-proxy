// Browser companion for @tr1v3r/dsh-proxy. Uses the Host settings namespace as
// the single source of truth: UI writes and profile patch edits converge.
window.__ModuleLoader__.load({
	id: '@tr1v3r/dsh-proxy',
	factory: (require) => {
		const module = { exports: {} };
		const React = require('react');
		const { Menu, Tooltip, IconChevronDownOutlineRegular, IconGlobeOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');
		const NS = 'dsh-proxy';
		const COPY = {
			zh: {
				title: '网络代理', description: '控制 DSH 进程内出站请求（子进程经导出的环境变量）；本地回环（localhost/127.0.0.1）默认直连。保存即生效、无需重启；也可直接编辑 profile 的 cordis.patch.yml',
				direct: '直连', system: '跟随系统', manual: '手动代理',
				proxy: '代理地址', bypass: '直连地址（每行一个）', exportEnv: '让新启动的子进程也使用代理',
				invalid: '请输入有效的 HTTP(S) 或 SOCKS5 代理地址',
				failed: '保存失败；配置可能已在别处修改，请重新选择后重试', readOnly: '当前设置只读',
				placeholder: 'http://127.0.0.1:7890 或 socks5://127.0.0.1:1080',
				quickLabel: '网络代理', loading: '读取中', quickSettings: '在「设置 → 网络代理」中编辑地址、直连规则与代理列表',
				manualMissing: '手动代理未配置有效地址', systemUnknown: '跟随系统；实际代理状态以 DSH 日志为准',
				manualEndpoint: '代理地址：{endpoint}',
				routeTitle: 'Host 最近应用的默认路由', routeUnavailable: '状态不可用（Host 不支持或连接已断开）',
				source_manual: '手动配置', source_environment: '环境变量', source_macos: '系统代理（macOS）', source_none: '无来源',
				code_direct: '已恢复原始 dispatcher', code_unknown: '未知路由状态', code_applied: '已应用', code_system_unavailable: '无可用系统代理', code_system_detection_error: '系统代理读取失败', code_system_apply_error: '系统代理应用失败', code_manual_missing: '缺少代理地址', code_manual_apply_error: '配置无效',
				baseline: '未由本插件代理：恢复原始 dispatcher（不保证物理直连）',
				routeCaveat: '只读快照，不是连接健康检测；NO_PROXY/回环规则可逐请求绕过。保存完成不代表 Host 已应用，可刷新确认。',
				refresh: '刷新路由快照', loopback: '回环绕过', on: '开启', off: '关闭',
				sessionLabel: '会话代理', follow: '跟随全局',
				sessionHint: '仅影响当前会话的进程内出站请求；子进程环境变量仍跟随全局设置',
				sessionApplied: '本会话独立路由已生效', sessionCleared: '本会话已恢复跟随全局',
				proxiesTitle: '代理列表', proxiesHint: '供会话窗口的代理按钮切换；只保存有效地址',
				addProxy: '添加代理', removeProxy: '删除', proxyName: '名称', proxyUrl: '地址',
				unnamedProxy: '未命名代理', sessionCustom: '自定义地址',
				noProxies: '代理列表为空：在下方「添加代理」后即可在会话中选择'
			},
			en: {
				title: 'Network proxy', description: 'Routes DSH in-process outbound requests (child processes via exported env); loopback (localhost/127.0.0.1) stays direct by default. Saves apply immediately, no restart; the profile cordis.patch.yml remains editable',
				direct: 'Direct', system: 'Follow system', manual: 'Manual proxy',
				proxy: 'Proxy URL', bypass: 'Bypass hosts (one per line)', exportEnv: 'Also proxy newly spawned processes',
				invalid: 'Enter a valid HTTP(S) or SOCKS5 proxy URL',
				failed: 'Save failed; settings may have changed elsewhere. Choose again to retry', readOnly: 'Settings are read-only',
				placeholder: 'http://127.0.0.1:7890 or socks5://127.0.0.1:1080',
				quickLabel: 'Network proxy', loading: 'Loading', quickSettings: 'Edit URLs, bypass rules and the proxy list: Settings → Network proxy',
				manualMissing: 'Manual proxy has no valid URL', systemUnknown: 'Follow system; see DSH logs for the effective route',
				manualEndpoint: 'Proxy endpoint: {endpoint}',
				routeTitle: 'Last host-applied default route', routeUnavailable: 'Status unavailable (unsupported or disconnected host)',
				source_manual: 'manual config', source_environment: 'environment variables', source_macos: 'system proxy (macOS)', source_none: 'no source',
				code_direct: 'original dispatcher restored', code_unknown: 'unknown route status', code_applied: 'applied', code_system_unavailable: 'no usable system proxy', code_system_detection_error: 'system proxy detection failed', code_system_apply_error: 'system proxy apply failed', code_manual_missing: 'missing proxy URL', code_manual_apply_error: 'invalid configuration',
				baseline: 'Not proxied by this plugin: original dispatcher restored (not necessarily direct)',
				routeCaveat: 'Read-only snapshot, not a health check. NO_PROXY/loopback rules may bypass individual requests. A saved revision may not yet be applied on the host; refresh to check.',
				refresh: 'Refresh route snapshot', loopback: 'Loopback bypass', on: 'on', off: 'off',
				sessionLabel: 'Session proxy', follow: 'Follow global',
				sessionHint: "Affects this conversation's in-process outbound requests only; child-process env still follows the global setting",
				sessionApplied: 'Session route applied', sessionCleared: 'Session now follows the global route',
				proxiesTitle: 'Proxy list', proxiesHint: 'Offered to the conversation proxy button; only valid URLs are saved',
				addProxy: 'Add proxy', removeProxy: 'Remove', proxyName: 'Name', proxyUrl: 'URL',
				unnamedProxy: 'Unnamed proxy', sessionCustom: 'Custom URL',
				noProxies: 'Proxy list is empty — add one below, then pick it in a conversation'
			}
		};
		const CSS = `
			/* ── Design tokens (generated via ui-ux-pro-max: Minimalism/Swiss,
			   density 8, subtle motion). Semantic colors alias the host theme
			   so light/dark keep following DSH; never hard-code hex here. ── */
			.dshProxyRow,
			.dshProxyQuick {
				--dshp-surface: var(--dsw-alias-bg-layer-2);
				--dshp-field: var(--dsw-alias-bg-input);
				--dshp-border: var(--dsw-alias-border-l2);
				--dshp-text: var(--dsw-alias-label-primary);
				--dshp-text-secondary: var(--dsw-alias-label-secondary);
				--dshp-text-muted: var(--dsw-alias-label-tertiary);
				--dshp-error: var(--dsw-alias-label-error);
				--dshp-brand: var(--dsw-alias-brand-primary);
				--dshp-hover: var(--dsw-alias-interactive-bg-hover);
				--dshp-font-size-xs: 11px;
				--dshp-font-size-sm: 12px;
				--dshp-font-size-md: 13px;
				--dshp-font-size-lg: 14px;
				--dshp-line-height: 1.5;
				--dshp-space-1: 4px;
				--dshp-space-2: 8px;
				--dshp-space-3: 12px;
				--dshp-space-4: 16px;
				--dshp-space-5: 20px;
				--dshp-radius-sm: 6px;
				--dshp-radius-md: 8px;
				--dshp-radius-lg: 12px;
				--dshp-radius-pill: 999px;
				--dshp-motion-fast: 150ms ease;
				--dshp-motion: 200ms ease;
			}
			@media (prefers-reduced-motion: reduce) {
				.dshProxyRow,
				.dshProxyQuick {
					--dshp-motion-fast: 0ms;
					--dshp-motion: 0ms;
				}
			}
			/* ── Page (standalone settings module) ── */
			.dshProxyRow{display:flex;flex-direction:column;gap:var(--dshp-space-4);color:var(--dshp-text);font-size:var(--dshp-font-size-md);line-height:var(--dshp-line-height)}
			.dshProxyGroup{display:flex;flex-direction:column;gap:var(--dshp-space-3);border:1px solid var(--dshp-border);background:var(--dshp-surface);border-radius:var(--dshp-radius-lg);padding:var(--dshp-space-4)}
			.dshProxyGroupTitle{font-size:var(--dshp-font-size-lg);font-weight:600;color:var(--dshp-text);margin:0}
			.dshProxyHeader{display:flex;align-items:center;gap:var(--dshp-space-2)}
			.dshProxyRowText{display:flex;flex:1;min-width:0;flex-direction:column;gap:var(--dshp-space-1);padding-right:var(--dshp-space-5)}
			.dshProxyTitle{font-size:var(--dshp-font-size-lg);font-weight:400;line-height:var(--dshp-line-height)}
			.dshProxyHint{color:var(--dshp-text-muted);font-size:var(--dshp-font-size-sm);font-weight:400;line-height:var(--dshp-line-height);margin:0}
			/* ── Mode selector ── */
			.dshProxyMode{display:inline-flex;align-items:center;gap:var(--dshp-space-3);height:36px;padding:0 14px;border:0;border-radius:var(--dshp-radius-pill);background:var(--dshp-field);color:var(--dshp-text);font:inherit;font-size:var(--dshp-font-size-lg);line-height:var(--dshp-line-height);white-space:nowrap;cursor:pointer;transition:background-color var(--dshp-motion-fast)}
			.dshProxyMode:hover:not(:disabled){background:var(--dshp-hover)}
			.dshProxyMode:focus-visible,.dshProxyField :focus-visible{outline:2px solid var(--dshp-text);outline-offset:2px}
			.dshProxyMode:disabled{opacity:.6;cursor:default}
			.dshProxyChevron{flex:none}
			.dshProxyCheck{display:inline-flex;align-items:center;gap:var(--dshp-space-2);cursor:pointer}
			/* ── Manual proxy form ── */
			.dshProxyForm{display:flex;flex-direction:column;gap:10px}
			.dshProxyField{display:flex;flex-direction:column;gap:5px}
			.dshProxyField input,.dshProxyField textarea{box-sizing:border-box;width:100%;padding:var(--dshp-space-2);border:1px solid var(--dshp-border);border-radius:var(--dshp-radius-md);background:var(--dshp-field);color:var(--dshp-text);font:inherit;transition:border-color var(--dshp-motion-fast)}
			.dshProxyField textarea{min-height:60px;resize:vertical}
			.dshProxyStatus{min-height:16px}
			.dshProxyError{color:var(--dshp-error);font-size:var(--dshp-font-size-sm);line-height:var(--dshp-line-height)}
			/* ── Sidebar quick switch (host sidebar scope) ── */
			.dshProxyQuick{box-sizing:border-box;flex:none;align-self:center;width:36px;height:36px;margin:0}
			.dshProxyQuickButton{width:36px;height:36px;display:flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:var(--dshp-radius-pill);background:transparent;color:var(--dshp-text);font:inherit;cursor:pointer;transition:background-color var(--dshp-motion-fast)}
			.dshProxyQuickButton:hover,.dshProxyQuickButton[aria-expanded="true"]{background:var(--dshp-hover)}
			.dshProxyQuickButton:focus-visible{outline:2px solid var(--dshp-text);outline-offset:2px}
			.dshProxyQuickButton:disabled{cursor:default;opacity:.6}
			.dshProxyQuickIcon{position:relative;flex:none;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center}
			.dshProxyQuickDot{position:absolute;right:-1px;bottom:-1px;width:6px;height:6px;border:1.5px solid var(--dsw-specific-sidebar-fill);border-radius:var(--dshp-radius-pill);background:var(--dshp-text-muted);transition:background-color var(--dshp-motion)}
			.dshProxyQuick[data-mode="manual"] .dshProxyQuickDot{background:var(--dshp-text)}
			.dshProxyQuick[data-mode="system"] .dshProxyQuickDot{background:var(--dshp-text)}
			.dshProxyQuick[data-session="on"] .dshProxyQuickDot{background:var(--dshp-brand)}
			.dshProxyQuickError{width:max-content;max-width:220px;padding:var(--dshp-space-1) var(--dshp-space-2);color:var(--dshp-error);font-size:var(--dshp-font-size-sm);line-height:var(--dshp-line-height)}
			/* ── Proxy list table control ── */
			.dshProxyTable{display:flex;flex-direction:column;gap:2px}
			.dshProxyTableHead,.dshProxyTableRow{display:grid;grid-template-columns:minmax(140px,32%) 1fr auto;gap:var(--dshp-space-2);align-items:center}
			.dshProxyTableHead{padding:var(--dshp-space-1) 10px;color:var(--dshp-text-muted);font-size:var(--dshp-font-size-xs);line-height:var(--dshp-line-height);border-bottom:1px solid var(--dshp-border)}
			.dshProxyTableRow{padding:var(--dshp-space-1) 6px;border-radius:var(--dshp-radius-md);transition:background-color var(--dshp-motion-fast)}
			.dshProxyTableRow:hover{background:var(--dshp-hover)}
			.dshProxyTableEmpty{padding:14px 10px;text-align:center;color:var(--dshp-text-muted);font-size:var(--dshp-font-size-sm);line-height:var(--dshp-line-height)}
			.dshProxyCellName,.dshProxyCellUrl{box-sizing:border-box;min-width:0;width:100%;border:1px solid var(--dshp-border);border-radius:var(--dshp-radius-md);background:var(--dshp-field);color:var(--dshp-text);font:inherit;font-size:var(--dshp-font-size-sm);padding:6px var(--dshp-space-2);transition:border-color var(--dshp-motion-fast)}
			.dshProxyCellName:focus-visible,.dshProxyCellUrl:focus-visible{outline:2px solid var(--dshp-text);outline-offset:2px}
			.dshProxyCellRemove{border:1px solid var(--dshp-border);background:transparent;color:var(--dshp-error);border-radius:var(--dshp-radius-md);padding:6px 10px;font:inherit;font-size:var(--dshp-font-size-sm);cursor:pointer;transition:background-color var(--dshp-motion-fast)}
			.dshProxyCellRemove:hover:not(:disabled){background:var(--dshp-hover)}
			.dshProxyCellRemove:focus-visible{outline:2px solid var(--dshp-text);outline-offset:2px}
			.dshProxyListAdd{align-self:flex-start;border:1px solid var(--dshp-border);background:var(--dshp-surface);color:var(--dshp-text);border-radius:var(--dshp-radius-md);padding:6px 10px;font:inherit;font-size:var(--dshp-font-size-sm);cursor:pointer;transition:background-color var(--dshp-motion-fast)}
			.dshProxyListAdd:hover:not(:disabled){background:var(--dshp-hover)}
			.dshProxyListAdd:disabled{opacity:.6;cursor:default}
		`;
		function ensureStyles() {
			if (document.querySelector('style[data-plugin-css="dsh-proxy"]')) return;
			const tag = document.createElement('style');
			tag.dataset.plugin = 'dsh-proxy';
			tag.dataset.pluginCss = 'dsh-proxy';
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		function modeOf(value) { return ['direct', 'system', 'manual'].includes(value?.mode) ? value.mode : value?.enabled ? 'manual' : 'direct'; }
		function proxyValid(value) {
			try {
				const url = new URL(value);
				return ['http:', 'https:', 'socks5:', 'socks5h:', 'socks:'].includes(url.protocol) && Boolean(url.hostname);
			} catch { return false; }
		}
		function redactedEndpoint(proxy) {
			try {
				const url = new URL(proxy);
				if (!proxyValid(proxy)) return null;
				return `${url.protocol}//${url.username || url.password ? '***@' : ''}${url.host}`;
			} catch { return null; }
		}
		/** Normalize the stored named-proxy list into editor drafts. */
		function proxiesFrom(value) {
			const list = Array.isArray(value?.proxies) ? value.proxies : [];
			return list
				.filter((entry) => entry && typeof entry === 'object')
				.map((entry) => ({ name: String(entry.name ?? ''), url: String(entry.url ?? '') }));
		}
		function fromSnapshot(snapshot) {
			const value = snapshot.value ?? {};
			return {
				mode: modeOf(value), proxy: value.proxy ?? '',
				noProxy: (value.noProxy ?? []).join('\n'), exportEnv: value.exportEnv !== false,
				proxies: proxiesFrom(value)
			};
		}
		function statusCodeLabel(code, t) {
			const key = typeof code === 'string' ? `code_${code.replaceAll('-', '_')}` : '';
			// Unknown host codes must not leak raw data or unresolved translation keys.
			return t(Object.hasOwn(COPY.en, key) ? key : 'code_unknown');
		}
		// A host apply snapshot, not a connectivity test or a per-request trace.
		function RouteStatus({ readStatus, revision, t }) {
			const [status, setStatus] = React.useState(null);
			const [loading, setLoading] = React.useState(false);
			const request = React.useRef(0);
			const refresh = React.useCallback(async () => {
				const id = ++request.current;
				setLoading(true);
				setStatus(null);
				try {
					const result = await readStatus();
					if (id === request.current) setStatus(result?.ok ? result.value : null);
				} catch { /* Missing/older/disconnected host: do not expose transport errors. */ }
				finally { if (id === request.current) setLoading(false); }
			}, [readStatus]);
			React.useEffect(() => {
				refresh();
				return () => { request.current += 1; };
			}, [refresh, revision]);
			return React.createElement('div', { className: 'dshProxyHint', 'aria-live': 'polite' },
				React.createElement('div', null, t('routeTitle')),
				loading ? t('loading') : !status ? t('routeUnavailable') : React.createElement('div', null,
					`${t(status.selectedMode)} · ${t(`source_${status.source}`) || status.source} · #${status.generation} · ${statusCodeLabel(status.code, t)}`,
					React.createElement('div', null, status.route === 'baseline' ? t('baseline') :
						`HTTP → ${status.httpEndpoint}; HTTPS → ${status.httpsEndpoint}`),
					React.createElement('div', null, `NO_PROXY: ${status.noProxyCount}; ${t('loopback')}: ${status.bypassLoopback ? t('on') : t('off')}`)),
				React.createElement('div', null, t('routeCaveat')),
				React.createElement('button', { type: 'button', className: 'dshProxyMode', disabled: loading, onClick: refresh }, t('refresh')));
		}
		function ProxyRow({ scope, t, readStatus }) {
			const snapshot = React.useSyncExternalStore(
				React.useCallback((listener) => scope.subscribe(listener), [scope]),
				React.useCallback(() => scope.getSnapshot(), [scope]),
				React.useCallback(() => scope.getSnapshot(), [scope])
			);
			const [draft, setDraft] = React.useState(() => fromSnapshot(snapshot));
			const [dirty, setDirty] = React.useState(false);
			const [saving, setSaving] = React.useState(false);
			const [error, setError] = React.useState('');
			const [open, setOpen] = React.useState(false);
			const [revision, setRevision] = React.useState(snapshot.revision);
			const generation = React.useRef(0);
			React.useEffect(() => {
				// Keep a staged edit and its revision fence when the profile patch changes.
				if (dirty || snapshot.status !== 'ready') return;
				const next = fromSnapshot(snapshot);
				setDraft((before) => JSON.stringify(before) === JSON.stringify(next) ? before : next);
				if (revision !== snapshot.revision) setRevision(snapshot.revision);
			}, [snapshot, dirty, revision]);
			React.useEffect(() => () => { generation.current += 1; }, []);
			if (snapshot.status !== 'ready') return null;
			const persist = async (fields, expectedRevision = revision) => {
				const id = ++generation.current;
				setSaving(true);
				setError('');
				try {
					await scope.mutate(Object.entries(fields).map(([key, value]) => ({ op: 'set', path: [key], value })), expectedRevision);
					if (id !== generation.current) return;
					const current = scope.getSnapshot();
					const saved = current.user ?? {};
					const accepted = current.revision !== expectedRevision && Object.entries(fields).every(([key, value]) => JSON.stringify(saved[key]) === JSON.stringify(value));
					if (!accepted) { setDraft(fromSnapshot(current)); setDirty(false); setRevision(current.revision); setError(t('failed')); return; }
					setDraft(fromSnapshot(current));
					setDirty(false);
					setRevision(current.revision);
				} catch {
					if (id === generation.current) {
						const current = scope.getSnapshot();
						setDirty(false); setDraft(fromSnapshot(current)); setRevision(current.revision); setError(t('failed'));
					}
				} finally { if (id === generation.current) setSaving(false); }
			};
			const changeMode = (mode) => {
				if (mode === draft.mode || saving) return;
				const next = { ...draft, mode };
				setDraft(next);
				setError('');
				if (mode === 'manual') {
					if (!proxyValid(next.proxy.trim())) { setDirty(true); return; }
					persist({ mode, proxy: next.proxy.trim(), noProxy: next.noProxy.split(/[\n,]/).map((rule) => rule.trim()).filter(Boolean), exportEnv: next.exportEnv });
					return;
				}
				persist({ mode });
			};
			const changeField = (patch) => { setDraft((before) => ({ ...before, ...patch })); setDirty(true); setError(''); };
			const commitManual = () => {
				if (!dirty || saving || draft.mode !== 'manual' || !proxyValid(draft.proxy.trim())) return;
				const next = { ...draft, proxy: draft.proxy.trim() };
				persist({
					proxy: next.proxy,
					noProxy: next.noProxy.split(/[\n,]/).map((rule) => rule.trim()).filter(Boolean),
					exportEnv: next.exportEnv,
					mode: 'manual'
				});
			};
			const invalid = draft.mode === 'manual' && dirty && !proxyValid(draft.proxy.trim());
			/* ---- named proxy list (offered to the conversation switcher) ---- */
			const changeProxies = (index, field, value) => {
				setDraft((before) => ({
					...before,
					proxies: before.proxies.map((entry, i) => (i === index ? { ...entry, [field]: value } : entry))
				}));
				setDirty(true);
				setError('');
			};
			// Blur commit: trim, drop blank rows, and persist only when every
			// remaining URL is valid — an invalid URL keeps its draft row and
			// the error, matching the manual-URL field's behavior.
			const commitProxies = () => {
				const cleaned = draft.proxies
					.map((entry) => ({ name: entry.name.trim(), url: entry.url.trim() }))
					.filter((entry) => entry.name !== '' || entry.url !== '');
				if (cleaned.some((entry) => !proxyValid(entry.url))) {
					setDraft((before) => ({ ...before, proxies: cleaned.length === before.proxies.length ? before.proxies : cleaned }));
					setError(t('invalid'));
					setDirty(true);
					return;
				}
				setError('');
				persist({ proxies: cleaned });
			};
			const removeProxy = (index) => {
				const cleaned = draft.proxies
					.filter((_, i) => i !== index)
					.map((entry) => ({ name: entry.name.trim(), url: entry.url.trim() }))
					.filter((entry) => entry.name !== '' || entry.url !== '');
				if (cleaned.some((entry) => !proxyValid(entry.url))) {
					setDraft((before) => ({ ...before, proxies: before.proxies.filter((_, i) => i !== index) }));
					setDirty(true);
					return;
				}
				persist({ proxies: cleaned });
			};
			const addProxy = () => {
				setDraft((before) => ({ ...before, proxies: [...before.proxies, { name: '', url: '' }] }));
				setDirty(true);
				setError('');
			};
			return React.createElement('div', { className: 'dshProxyRow' },
				// ── 出站模式 ──
				React.createElement('section', { className: 'dshProxyGroup' },
					React.createElement('div', { className: 'dshProxyHeader' },
						React.createElement('div', { className: 'dshProxyRowText' },
							React.createElement('div', { className: 'dshProxyTitle' }, t('title')),
							React.createElement('div', { className: 'dshProxyHint' }, t('description'))),
						React.createElement(Menu, {
							open, onClose: () => setOpen(false),
							items: ['direct', 'system', 'manual'].map((mode) => ({ id: mode, label: t(mode) })),
							selectedId: draft.mode, align: 'end', portal: true,
							onSelect: (mode) => { setOpen(false); changeMode(mode); },
							anchor: React.createElement('button', {
								type: 'button', className: 'dshProxyMode', 'aria-label': t('title'),
								'aria-haspopup': 'menu', 'aria-expanded': open,
								disabled: !snapshot.writable || saving,
								onClick: () => setOpen((value) => !value)
							}, t(draft.mode), React.createElement(IconChevronDownOutlineRegular, { className: 'dshProxyChevron' }))
						}))),
				// ── 全局手动代理 ──
				draft.mode === 'manual' && React.createElement('section', { className: 'dshProxyGroup' },
					React.createElement('h3', { className: 'dshProxyGroupTitle' }, t('proxy')),
					React.createElement('div', { className: 'dshProxyForm' },
						React.createElement('label', { className: 'dshProxyField' }, t('proxy'), React.createElement('input', {
							type: 'text', value: draft.proxy, placeholder: t('placeholder'), spellCheck: false,
							disabled: !snapshot.writable || saving, onChange: (event) => changeField({ proxy: event.target.value }),
							onBlur: commitManual, onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } } })),
						React.createElement('label', { className: 'dshProxyField' }, t('bypass'), React.createElement('textarea', {
							value: draft.noProxy, disabled: !snapshot.writable || saving,
							onChange: (event) => changeField({ noProxy: event.target.value }), onBlur: commitManual })),
						React.createElement('label', { className: 'dshProxyCheck' }, React.createElement('input', {
							type: 'checkbox', checked: draft.exportEnv, disabled: !snapshot.writable || saving,
							onChange: (event) => {
								const next = { ...draft, exportEnv: event.target.checked };
								setDraft(next);
								setDirty(true);
								if (proxyValid(next.proxy.trim())) {
									persist({ proxy: next.proxy.trim(), noProxy: next.noProxy.split(/[\n,]/).map((rule) => rule.trim()).filter(Boolean), exportEnv: next.exportEnv, mode: 'manual' });
								}
							} }), t('exportEnv')))),
				// ── 代理列表（供会话切换）──
				React.createElement('section', { className: 'dshProxyGroup' },
					React.createElement('h3', { className: 'dshProxyGroupTitle' }, t('proxiesTitle')),
					React.createElement('p', { className: 'dshProxyHint' }, t('proxiesHint')),
					React.createElement('div', { className: 'dshProxyTable', role: 'table', 'aria-label': t('proxiesTitle') },
						React.createElement('div', { className: 'dshProxyTableHead', role: 'row' },
							React.createElement('span', { role: 'columnheader' }, t('proxyName')),
							React.createElement('span', { role: 'columnheader' }, t('proxyUrl')),
							React.createElement('span', { role: 'columnheader' })),
						draft.proxies.length === 0
							? React.createElement('div', { className: 'dshProxyTableEmpty', role: 'row' }, t('noProxies'))
							: draft.proxies.map((entry, index) => React.createElement('div', { key: index, className: 'dshProxyTableRow', role: 'row' },
								React.createElement('input', {
									className: 'dshProxyCellName', value: entry.name, placeholder: t('proxyName'),
									'aria-label': t('proxyName'), disabled: !snapshot.writable || saving, spellCheck: false,
									onChange: (event) => changeProxies(index, 'name', event.target.value),
									onBlur: commitProxies,
									onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }
								}),
								React.createElement('input', {
									className: 'dshProxyCellUrl', value: entry.url, placeholder: t('placeholder'), spellCheck: false,
									'aria-label': t('proxyUrl'), disabled: !snapshot.writable || saving,
									onChange: (event) => changeProxies(index, 'url', event.target.value),
									onBlur: commitProxies,
									onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }
								}),
								React.createElement('button', {
									type: 'button', className: 'dshProxyCellRemove', 'aria-label': t('removeProxy'),
									disabled: !snapshot.writable || saving, onClick: () => removeProxy(index)
								}, t('removeProxy'))))),
					React.createElement('button', {
						type: 'button', className: 'dshProxyListAdd', disabled: !snapshot.writable || saving, onClick: addProxy
					}, t('addProxy'))),
				// ── Host 已应用路由快照 ──
				React.createElement('section', { className: 'dshProxyGroup' },
					React.createElement(RouteStatus, { readStatus, revision: snapshot.revision, t })),
				(!snapshot.writable || invalid || error) && React.createElement('div', { className: 'dshProxyStatus' },
					!snapshot.writable && React.createElement('span', { className: 'dshProxyHint' }, t('readOnly')),
					invalid && React.createElement('span', { className: 'dshProxyError', role: 'alert' }, t('invalid')),
					error && React.createElement('span', { className: 'dshProxyError', role: 'alert' }, error)));
		}
		function ProxyQuick({ scope, t, wide }) {
			const snapshot = React.useSyncExternalStore(
				React.useCallback((listener) => scope.subscribe(listener), [scope]),
				React.useCallback(() => scope.getSnapshot(), [scope]),
				React.useCallback(() => scope.getSnapshot(), [scope])
			);
			const [open, setOpen] = React.useState(false);
			const [saving, setSaving] = React.useState(false);
			const [error, setError] = React.useState('');
			const inFlight = React.useRef(false);
			const alive = React.useRef(true);
			React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
			const ready = snapshot.status === 'ready';
			const mode = ready ? modeOf(snapshot.value) : 'direct';
			const endpoint = mode === 'manual' ? redactedEndpoint(snapshot.value.proxy) : null;
			const stateLabel = ready ? t(mode) : t('loading');
			const detail = mode === 'manual' ? (endpoint ? t('manualEndpoint', { endpoint }) : t('manualMissing'))
				: mode === 'system' ? t('systemUnknown') : '';
			const label = `${t('quickLabel')}: ${stateLabel}${detail ? ` — ${detail}` : ''}. ${t('quickSettings')}`;
			const switchMode = async (next) => {
				setOpen(false);
				if (!ready || inFlight.current || next === mode) return;
				if (!snapshot.writable) { setError(t('readOnly')); return; }
				if (next === 'manual' && !proxyValid(snapshot.value.proxy)) { setError(t('manualMissing')); return; }
				if (scope.getSnapshot().revision !== snapshot.revision) { setError(t('failed')); return; }
				inFlight.current = true;
				setSaving(true);
				setError('');
				const expectedRevision = snapshot.revision;
				try {
					await scope.mutate([{ op: 'set', path: ['mode'], value: next }], expectedRevision);
					const current = scope.getSnapshot();
					if (alive.current && (current.status !== 'ready' || modeOf(current.value) !== next || current.user?.mode !== next)) {
						setError(t('failed'));
					}
				} catch { if (alive.current) setError(t('failed')); }
				finally { inFlight.current = false; if (alive.current) setSaving(false); }
			};
			const anchor = React.createElement(Tooltip, { label, delayMs: 500, disabled: open },
				React.createElement('button', {
					type: 'button', className: 'dshProxyQuickButton',
					'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': open,
					disabled: !ready || saving,
					onClick: () => setOpen((value) => !value)
				}, React.createElement('span', { className: 'dshProxyQuickIcon', 'aria-hidden': true },
					React.createElement(IconGlobeOutlineRegular, { size: wide ? 16 : 18 }),
					React.createElement('span', { className: 'dshProxyQuickDot' }))));
			return React.createElement('div', { className: 'dshProxyQuick', 'data-mode': ready ? mode : 'loading' },
				React.createElement(Menu, {
					open, onClose: () => setOpen(false), portal: true, align: 'start',
					items: ['direct', 'system', 'manual'].map((id) => ({ id, label: t(id) })),
					selectedId: ready ? mode : undefined, onSelect: switchMode, anchor
				}),
				error && React.createElement('div', { className: 'dshProxyQuickError', role: 'alert' }, error));
		}
		/**
		 * Per-session proxy button for the conversation window
		 * (`conversation.input.left`). The seat's inject hands us the
		 * sessionId; the proxy menu is built from the settings namespace's
		 * named-proxy list, and switching talks to the authenticated
		 * /api/dsh-proxy/session-routes route. Renders null on hosts without
		 * the endpoint (older plugin half) or outside a session scope.
		 */
		function SessionProxyQuick({ sessionId, t, scope }) {
			const [info, setInfo] = React.useState(null);
			const [available, setAvailable] = React.useState(null);
			const [open, setOpen] = React.useState(false);
			const [saving, setSaving] = React.useState(false);
			const [notice, setNotice] = React.useState('');
			const settingsSnapshot = React.useSyncExternalStore(
				React.useCallback((listener) => (scope ? scope.subscribe(listener) : () => {}), [scope]),
				React.useCallback(() => (scope ? scope.getSnapshot() : null), [scope]),
				React.useCallback(() => (scope ? scope.getSnapshot() : null), [scope])
			);
			// Only valid URLs become menu entries; blank/invalid drafts from a
			// staged settings edit are ignored here.
			const proxies = proxiesFrom(settingsSnapshot?.value ?? {}).filter((entry) => proxyValid(entry.url));
			const load = React.useCallback(async () => {
				try {
					const response = await fetch('api/dsh-proxy/session-routes', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000) });
					if (!response.ok) { setAvailable(false); return; }
					setInfo(await response.json());
					setAvailable(true);
				} catch {
					setAvailable(false);
				}
			}, []);
			React.useEffect(() => { if (sessionId) load(); }, [sessionId, load]);
			if (!sessionId || available === null || available === false) return null;
			const mine = (info?.routes ?? []).find((route) => route.sessionId === sessionId) ?? null;
			const globalMode = info?.global?.selectedMode ?? null;
			// The route list reports redacted URLs, so match the current
			// override back to a list entry by its redacted form.
			let currentId = 'follow';
			if (mine) {
				if (mine.mode === 'direct') currentId = 'direct';
				else if (mine.mode === 'manual') {
					const match = proxies.find((entry) => redactedEndpoint(entry.url) === mine.proxy);
					currentId = match ? `url:${match.url}` : `url:${mine.proxy}`;
				}
			}
			const stateLabel = mine
				? (mine.mode === 'manual' ? `${t('manual')} — ${mine.proxy}` : t(mine.mode))
				: `${t('follow')}${globalMode ? `（${t(globalMode)}）` : ''}`;
			const label = `${t('sessionLabel')}: ${stateLabel}. ${t('sessionHint')}`;
			const pick = async (id) => {
				setOpen(false);
				if (saving || id === currentId || id === 'empty') return;
				let route;
				if (id === 'follow') route = null;
				else if (id === 'direct') route = { mode: 'direct' };
				else if (id.startsWith('url:')) {
					const url = id.slice(4);
					if (!proxyValid(url)) return;
					route = { mode: 'manual', proxy: url };
				} else return;
				setSaving(true);
				setNotice('');
				try {
					const response = await fetch('api/dsh-proxy/session-routes', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ sessionId, route })
					});
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					setInfo(await response.json());
					setNotice(route === null ? t('sessionCleared') : t('sessionApplied'));
				} catch {
					setNotice(t('failed'));
				} finally {
					setSaving(false);
				}
			};
			const anchor = React.createElement(Tooltip, { label, delayMs: 500, disabled: open },
				React.createElement('button', {
					type: 'button', className: 'dshProxyQuickButton',
					'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': open,
					disabled: saving,
					onClick: () => { if (!open) load(); setOpen((value) => !value); }
				}, React.createElement('span', { className: 'dshProxyQuickIcon', 'aria-hidden': true },
					React.createElement(IconGlobeOutlineRegular, { size: 18 }),
					React.createElement('span', { className: 'dshProxyQuickDot' }))));
			const items = [
				{ id: 'follow', label: `${t('follow')}${globalMode ? `（${t(globalMode)}）` : ''}` },
				{ id: 'direct', label: t('direct') },
				...proxies.map((entry) => ({
					id: `url:${entry.url}`,
					label: entry.name.trim() || (redactedEndpoint(entry.url) ?? t('unnamedProxy'))
				}))
			];
			if (proxies.length === 0) items.push({ id: 'empty', label: t('noProxies'), disabled: true });
			if (currentId.startsWith('url:') && !items.some((item) => item.id === currentId)) {
				// A session route whose URL is not in the list (set via /proxy
				// manual): keep it visible and re-selectable, never editable.
				items.push({ id: currentId, label: `${t('sessionCustom')} — ${mine.proxy}` });
			}
			return React.createElement('div', {
				className: 'dshProxyQuick', 'data-session': mine ? 'on' : 'off', 'data-mode': mine ? mine.mode : (globalMode ?? 'direct')
			},
				React.createElement(Menu, {
					open, onClose: () => setOpen(false), portal: true, align: 'start',
					items, selectedId: currentId, onSelect: pick, anchor
				}),
				notice && React.createElement('div', { className: 'dshProxyQuickError', role: 'status' }, notice));
		}
		const inject = ['slots', 'locale', 'configForms'];
		function apply(ctx) {
			ensureStyles();
			ctx.effect(() => ctx.locale.register('settings.dshProxy', COPY), 'dsh-proxy: translations');
			const t = ctx.locale.bind('settings.dshProxy');
			const scope = ctx.configForms.get(NS);
			// Match the host's public authenticated Fetch route. A relative URL
			// preserves the deployment base path, like DSH's file-upload client.
			const readStatus = async () => {
				const response = await fetch('api/dsh-proxy/status', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000) });
				return response.ok ? { ok: true, value: await response.json() } : null;
			};
			// Standalone settings module ("网络代理"), a peer of "通用" — the
			// section seat's label() names the entry in the settings nav.
			ctx.slots.inject('settings.section', () => ctx.slots.register({
				name: 'settings.section', id: NS, order: 25, locale: 'settings.dshProxy',
				label: () => t('quickLabel'),
				inject: () => ({ scope, t, readStatus })
			}, ProxyRow));
			ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
				name: 'sidebar.footer.action', id: 'dsh-proxy-status', order: 10, locale: 'settings.dshProxy',
				inject: () => ({ scope, t, readStatus })
			}, ProxyQuick));
			// Conversation-window seat: per-session proxy switching. The seat
			// hands the current sessionId to inject; unavailable hosts (no
			// session-routes endpoint) render nothing.
			ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
				name: 'conversation.input.left', id: 'dsh-proxy-session', order: 15, locale: 'settings.dshProxy',
				inject: (sessionId) => ({ sessionId, t, scope })
			}, SessionProxyQuick));
		}
		module.exports = { apply, inject };
		return module.exports;
	}
});
