'use strict';

'require view';
'require poll';
'require dom';
'require ui';
'require uci';
'require chord.ui as chordUI';
'require chord.rpc as chordRpc';

var MIRROR_PRESETS = [
	{ value: '', label: _('Direct (No Mirror)') },
	{ value: 'https://gh-proxy.org/', label: _('https://gh-proxy.org/') },
	{ value: 'https://ghfast.top/', label: _('https://ghfast.top/') },
	{ value: 'https://mirror.ghproxy.com/', label: _('https://mirror.ghproxy.com/') }
];
var CUSTOM_MIRROR = '__custom__';

function trim(s) {
	return String(s == null ? '' : s).trim();
}

function getScalar(v) {
	if (Array.isArray(v))
		return v.length ? v[0] : '';
	return v;
}

function toBool(v, def) {
	if (v == null || v === '')
		return !!def;
	if (typeof v === 'boolean')
		return v;
	if (Array.isArray(v))
		v = v.length ? v[0] : '';
	var s = String(v).trim().toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on' || s === 'enabled';
}

function formatKb(kb) {
	var n = Number(kb);
	if (!isFinite(n) || n < 0)
		return '0 KB';
	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' MB';
	return Math.round(n) + ' KB';
}

function notify(type, message, opts) {
	var t = type || 'info';
	if (typeof chordUI !== 'undefined' && chordUI && typeof chordUI.notify === 'function')
		return chordUI.notify(t, message, opts);
	if (typeof ui.addTimeLimitedNotification === 'function')
		return ui.addTimeLimitedNotification(null, E('p', {}, message), (t === 'error' ? 8000 : 4000), t);
	return ui.addNotification(null, E('p', {}, message), t);
}

function errorText(res, fallback) {
	if (!res)
		return fallback;
	if (res.error)
		return res.error;
	if (res.output)
		return res.output;
	return fallback;
}

function clearNode(node) {
	if (!node)
		return;
	while (node.firstChild)
		node.removeChild(node.firstChild);
}

function fieldRow(title, desc, control) {
	var children = [control];
	if (desc)
		children.push(E('div', { 'class': 'cbi-value-description' }, desc));
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title' }, title),
		E('div', { 'class': 'cbi-value-field' }, children)
	]);
}

function applyUciChanges() {
	if (ui.changes && typeof ui.changes.apply === 'function')
		return Promise.resolve(ui.changes.apply(true));
	return Promise.resolve();
}

function normalizeProfiles(raw) {
	var list = [];
	if (raw && Array.isArray(raw.profiles))
		list = raw.profiles;
	else if (Array.isArray(raw))
		list = raw;
	var names = [];
	list.forEach(function(p) {
		var name = '';
		if (typeof p === 'string')
			name = trim(p);
		else if (p && typeof p === 'object')
			name = trim(p.name || p.profile || '');
		if (name && names.indexOf(name) < 0)
			names.push(name);
	});
	return names;
}

function readGlobalState(profiles) {
	var names = Array.isArray(profiles) ? profiles.slice() : [];
	var profile = trim(getScalar(uci.get('chord', 'global', 'profile')));
	var enabled = toBool(uci.get('chord', 'global', 'enabled'), false);
	var mirror = trim(getScalar(uci.get('chord', 'global', 'github_mirror')));
	var core = trim(getScalar(uci.get('chord', 'global', 'core'))).toLowerCase() === 'mihomo' ? 'mihomo' : 'concord';
	if (profile && names.indexOf(profile) < 0)
		names.push(profile);
	return {
		enabled: enabled,
		profile: profile,
		core: core,
		profiles: names,
		github_mirror: mirror
	};
}

function runningBadge(running) {
	return chordUI.badge(running ? _('Running') : _('Stopped'), running ? 'running' : 'stopped');
}

function overallHealth(st) {
	var coreRunning = !!(st.concord_running || st.running);
	var helperRunning = !!(st.helper_running || st.chord_helper_running);
	if (coreRunning && helperRunning)
		return { label: _('Running'), variant: 'running' };
	if (!coreRunning && !helperRunning)
		return st.enabled
			? { label: _('Error'), variant: 'warning' }
			: { label: _('Stopped'), variant: 'stopped' };
	return { label: _('Degraded'), variant: 'warning' };
}

return view.extend({
	statusData: null,
	statusNode: null,
	globalState: null,
	coreUpdateInfo: null,

	load: function() {
		return uci.load('chord').catch(function() {
			return null;
		}).then(function() {
			return Promise.all([
				chordRpc.callStatus().catch(function() { return {}; }),
				chordRpc.callListProfiles().catch(function() { return {}; })
			]);
		}).then(function(res) {
			var status = (res && res[0]) ? res[0] : {};
			var profiles = normalizeProfiles(res && res[1]);
			return {
				status: status,
				profiles: profiles,
				globalState: readGlobalState(profiles)
			};
		});
	},

	buildActionBar: function() {
		var self = this;
		var activeCore = (this.globalState && this.globalState.core === 'mihomo') ? 'mihomo' : 'concord';
		var reloadHint = activeCore === 'mihomo'
			? _('Reload rules via Mihomo HTTP controller (PUT /configs?force=true)')
			: _('Reload rules via SIGHUP without dropping active connections');

		var openBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			'type': 'button',
			'style': 'font-size:110%;font-weight:700;padding:8px 18px;',
			'click': function() { return self.handleOpenUi(); }
		}, _('Open Zashboard Panel'));

		var reloadBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'title': reloadHint,
			'click': function() { return self.handleAction('reload'); }
		}, _('Hot Reload'));

		var restartBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() { return self.handleAction('restart'); }
		}, _('Restart Service'));

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;' }, [
				openBtn,
				reloadBtn,
				restartBtn
			]),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-top:6px;' }, reloadHint)
		]);
	},

	buildServiceControlSection: function() {
		var self = this;
		var state = this.globalState || { enabled: false, profile: '', core: 'concord', profiles: [] };
		state.core = (state.core === 'mihomo') ? 'mihomo' : 'concord';

		var coreSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:360px;box-sizing:border-box;'
		}, [
			E('option', { 'value': 'concord', 'selected': state.core === 'concord' ? 'selected' : null }, 'concord (Rust / built-in tsnet)'),
			E('option', { 'value': 'mihomo', 'selected': state.core === 'mihomo' ? 'selected' : null }, 'mihomo (Go / Clash.Meta)')
		]);
		coreSel.addEventListener('change', function() {
			state.core = coreSel.value === 'mihomo' ? 'mihomo' : 'concord';
		});
		this.coreSelectEl = coreSel;

		var coreNotice = state.core === 'mihomo'
			? E('div', { 'class': 'alert-message warning', 'style': 'margin-top:6px;' },
				_('Mihomo mode active: Concord-exclusive mesh.tailscale, libconcord_tsnet.so, and TAILSCALE outbound are unavailable.'))
			: null;

		var enableCb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		enableCb.checked = !!state.enabled;
		enableCb.addEventListener('change', function() {
			state.enabled = enableCb.checked;
		});

		var profileSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:360px;box-sizing:border-box;'
		});
		var autoOpt = E('option', { 'value': '' }, _('Auto (first available profile)'));
		if (!state.profile)
			autoOpt.selected = true;
		profileSel.appendChild(autoOpt);
		(state.profiles || []).forEach(function(name) {
			var o = E('option', { 'value': name }, name);
			if (state.profile === name)
				o.selected = true;
			profileSel.appendChild(o);
		});
		profileSel.addEventListener('change', function() {
			state.profile = profileSel.value;
		});

		var saveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'type': 'button',
			'click': function(ev) { return self.handleSaveService(ev.currentTarget); }
		}, _('Save & Apply'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Service Control')),
			fieldRow(
				_('Proxy Core'),
				_('Select proxy core binary. Switching performs a pre-flight -t validation and rolls back automatically on failure.'),
				coreNotice ? E('div', {}, [coreSel, coreNotice]) : coreSel
			),
			fieldRow(
				_('Enable Service'),
				_('Save-to-apply: changes are written to UCI and then the service is started, stopped, or restarted as needed.'),
				E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;' }, [
					enableCb,
					' ',
					_('Enable the Chord service on boot')
				])
			),
			fieldRow(
				_('Active Profile'),
				_('Profile used when compiling the runtime configuration.'),
				profileSel
			),
			E('div', { 'style': 'margin-top:8px;' }, [saveBtn])
		]);
	},

	buildDownloadsSection: function() {
		var self = this;
		var state = this.globalState || { github_mirror: '' };
		var currentMirror = trim(state.github_mirror);
		var presetValues = MIRROR_PRESETS.map(function(m) { return m.value; });
		var isPreset = presetValues.indexOf(currentMirror) >= 0;
		var selected = isPreset ? currentMirror : CUSTOM_MIRROR;

		var mirrorSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:360px;box-sizing:border-box;'
		});
		MIRROR_PRESETS.forEach(function(m) {
			var o = E('option', { 'value': m.value }, m.label);
			if (m.value === selected)
				o.selected = true;
			mirrorSel.appendChild(o);
		});
		var customOpt = E('option', { 'value': CUSTOM_MIRROR }, _('Custom...'));
		if (selected === CUSTOM_MIRROR)
			customOpt.selected = true;
		mirrorSel.appendChild(customOpt);

		var customInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('https://mirror.example.com/'),
			'value': isPreset ? '' : currentMirror
		});
		customInput.style.width = '100%';
		customInput.style.maxWidth = '360px';
		customInput.style.boxSizing = 'border-box';
		var customWrap = E('div', { 'style': 'margin-top:6px;' }, [customInput]);
		customWrap.style.display = (selected === CUSTOM_MIRROR) ? '' : 'none';

		function syncMirrorState() {
			state.github_mirror = (mirrorSel.value === CUSTOM_MIRROR)
				? trim(customInput.value)
				: mirrorSel.value;
		}
		mirrorSel.addEventListener('change', function() {
			customWrap.style.display = (mirrorSel.value === CUSTOM_MIRROR) ? '' : 'none';
			syncMirrorState();
		});
		customInput.addEventListener('input', syncMirrorState);
		customInput.addEventListener('change', syncMirrorState);
		if (selected === CUSTOM_MIRROR)
			state.github_mirror = trim(customInput.value);

		var saveMirrorBtn = E('button', {
			'class': 'btn cbi-button cbi-button-save',
			'type': 'button',
			'click': function(ev) { return self.handleSaveMirror(ev.currentTarget); }
		}, _('Save Mirror'));

		this.uiStatusHost = E('span', {});
		this.coreVersionHost = E('span', {});

		var uiRow = fieldRow(
			_('Zashboard UI'),
			_('Static dashboard served by the Concord core API.'),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
				this.uiStatusHost,
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': function() { return self.handleInstallUi(); }
				}, _('Download / Update Zashboard'))
			])
		);

		this.updateCoreBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'type': 'button',
			'style': 'display:none;',
			'click': function(ev) { return self.handleUpdateCore(ev.currentTarget); }
		}, _('Update Core'));

		var coreRow = fieldRow(
			_('Concord Core'),
			_('Updates validate the current runtime configuration and roll back automatically if startup fails.'),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
				this.coreVersionHost,
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': function(ev) { return self.handleCheckCoreUpdate(ev.currentTarget); }
				}, _('Check Update')),
				this.updateCoreBtn
			])
		);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Downloads & Updates')),
			fieldRow(
				_('Global GitHub Mirror'),
				_('Applies globally to Zashboard, Concord core, .mrs rules, and addon node imports.'),
				E('div', {}, [
					mirrorSel,
					customWrap,
					E('div', { 'style': 'margin-top:6px;' }, [saveMirrorBtn])
				])
			),
			uiRow,
			coreRow
		]);
	},

	buildStatusCards: function(st) {
		var coreName = String(st.core || (this.globalState && this.globalState.core) || 'concord').toLowerCase() === 'mihomo' ? 'mihomo' : 'concord';
		var coreTitle = coreName === 'mihomo' ? 'Mihomo' : 'Concord';
		var coreRunning = !!(st.core_running != null ? st.core_running : (st.concord_running || st.running));
		var helperRunning = !!(st.helper_running || st.chord_helper_running);
		var dns = st.dns || {};
		var proxy = st.proxy || {};
		var version = st.core_version || st.concord_version || st.version || '';
		var activeProfile = st.active_profile || '';
		var uiReady = !!st.ui_ready;
		var uiSource = st.ui_source || '';
		var nftActive = !!st.nft_active;
		var coreRss = st.concord_rss_kb != null ? st.concord_rss_kb : st.rss_kb;
		var helperRss = st.helper_rss_kb != null ? st.helper_rss_kb : 0;
		var totalRss = st.memory_rss_kb != null ? st.memory_rss_kb : ((Number(coreRss) || 0) + (Number(helperRss) || 0));
		var corePid = st.core_pid != null ? st.core_pid : (st.concord_pid != null ? st.concord_pid : st.pid);
		var health = overallHealth(st);

		function row(label, value) {
			var valNode = (value && typeof value === 'object') ? value : E('strong', {}, String(value == null ? '' : value));
			return E('div', { 'style': 'margin:2px 0;' }, [
				E('span', { 'style': 'opacity:0.75;' }, label + _(': ')),
				valNode
			]);
		}

		function card(title, rows) {
			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.35);border-radius:6px;padding:10px 12px;'
			}, [E('h4', { 'style': 'margin:0 0 6px 0;' }, title)].concat(rows));
		}

		var verText = version !== '' ? version : _('Unknown');
		if (this.coreUpdateInfo && this.coreUpdateInfo.latest_tag) {
			verText += this.coreUpdateInfo.update_available
				? (' (' + _('Latest: ') + this.coreUpdateInfo.latest_tag + ')')
				: (' (' + _('Up to date') + ')');
		}

		var cards = [
			card(_('Service Status'), [
				row(_('Overall Status'), chordUI.badge(health.label, health.variant)),
				row(coreTitle + ' ' + _('Core'), runningBadge(coreRunning)),
				row(_('DNS Helper'), runningBadge(helperRunning))
			]),
			card(_('Version and Resources'), [
				row(coreTitle + ' ' + _('Version'), verText),
				row(_('Active Profile'), activeProfile !== '' ? activeProfile : _('Not Selected')),
				row(_('Combined RSS') + ' (' + coreName + ' + helper)', formatKb(totalRss))
			]),
			card(_('DNS and Transparent Proxy'), [
				row(_('DNS Mode'), (dns.access_mode || st.dns_access_mode || 'dnat') + ' / ' + (dns.mode || 'managed')),
				row(_('Resolution Mode'), dns.enhanced_mode || st.dns_enhanced_mode || 'fake-ip'),
				row(_('Proxy Mode'), proxy.mode || st.proxy_mode || 'redirect')
			]),
			card(_('Proxy Core') + ' (' + coreName + ')', [
				row(_('Running Status'), runningBadge(coreRunning)),
				row(_('PID'), corePid != null ? String(corePid) : '-'),
				row(_('Memory Usage (RSS)'), formatKb(coreRss))
			]),
			card(_('DNS Tap (chord-helper)'), [
				row(_('Running Status'), runningBadge(helperRunning)),
				row(_('PID'), st.helper_pid != null ? String(st.helper_pid) : '-'),
				row(_('Memory Usage (RSS)'), formatKb(helperRss))
			]),
			card(_('Dashboard and Firewall'), [
				row(_('Zashboard'), chordUI.badge(uiReady ? _('Ready') : _('Not Installed'), uiReady ? 'ok' : 'neutral')),
				row(_('Service Enabled'), chordUI.badge(st.enabled ? _('Enabled') : _('Disabled'), st.enabled ? 'ok' : 'neutral')),
				row(_('nftables'), chordUI.badge(
					nftActive ? ((st.nft_table || 'inet chord') + ' ' + _('Loaded')) : _('Not Loaded'),
					nftActive ? 'ok' : 'warning'
				))
			])
		];

		if (uiSource) {
			cards[cards.length - 1].appendChild(E('div', { 'class': 'chord-muted', 'style': 'margin-top:4px;' }, uiSource));
		}

		return E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;'
		}, cards);
	},

	updateDownloadStatus: function(st) {
		st = st || {};
		if (this.uiStatusHost) {
			clearNode(this.uiStatusHost);
			var ready = !!st.ui_ready;
			this.uiStatusHost.appendChild(chordUI.badge(ready ? _('Ready') : _('Not Installed'), ready ? 'ok' : 'neutral'));
		}
		if (this.coreVersionHost) {
			clearNode(this.coreVersionHost);
			var version = st.concord_version || st.version || '';
			this.coreVersionHost.appendChild(E('code', {}, version !== '' ? version : _('Unknown')));
			if (this.coreUpdateInfo && this.coreUpdateInfo.latest_tag) {
				this.coreVersionHost.appendChild(E('span', {}, ' '));
				var upd = !!this.coreUpdateInfo.update_available;
				this.coreVersionHost.appendChild(chordUI.badge(
					upd ? (_('Latest: ') + this.coreUpdateInfo.latest_tag) : _('Up to date'),
					upd ? 'warning' : 'ok'
				));
			}
		}
		if (this.updateCoreBtn) {
			var canUpdate = !!(this.coreUpdateInfo && this.coreUpdateInfo.update_available);
			this.updateCoreBtn.style.display = canUpdate ? '' : 'none';
		}
	},

	updateStatus: function(st) {
		this.statusData = st || {};
		if (this.statusNode)
			dom.content(this.statusNode, this.buildStatusCards(this.statusData));
		this.updateDownloadStatus(this.statusData);
	},

	buildProviderHealthSection: function() {
		var self = this;
		var host = E('div', { 'class': 'chord-muted' }, _('Click Refresh to query /providers/proxies and /providers/rules from the active core.'));
		this.providerHealthHost = host;
		var btn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() {
				btn.disabled = true;
				chordRpc.callProviderHealth().then(function(res) {
					self.renderProviderHealth(res || {});
				}, function(err) {
					dom.content(host, E('div', { 'class': 'alert-message error' }, _('Failed to load provider health: ') + (err && err.message ? err.message : '')));
				}).then(function() { btn.disabled = false; });
			}
		}, _('Refresh Provider Health'));
		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' }, [
				E('h3', { 'style': 'margin:0;' }, _('Provider & Rule-Set Health')),
				btn
			]),
			E('div', { 'style': 'margin-top:8px;' }, [host])
		]);
	},

	renderProviderHealth: function(res) {
		if (!this.providerHealthHost)
			return;
		if (!res || !res.ok) {
			dom.content(this.providerHealthHost, E('div', { 'class': 'alert-message warning' },
				_('Unable to query provider health (is the core running?).')));
			return;
		}
		var sum = res.summary || {};
		var badges = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;' }, [
			chordUI.badge(_('Proxy Providers') + ': ' + (sum.proxy_providers || 0) + ' (' + (sum.total_nodes || 0) + ' ' + _('nodes') + ')', 'neutral'),
			chordUI.badge(_('Rule Providers') + ': ' + (sum.rule_providers || 0) + ' (' + (sum.total_rules || 0) + ' ' + _('rules') + ')', 'neutral'),
			chordUI.badge(_('Alerts') + ': ' + (sum.alerts || 0), (sum.alerts || 0) > 0 ? 'warning' : 'ok')
		]);
		var rows = [];
		(res.proxies || []).forEach(function(p) {
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, 'proxy'),
				E('td', { 'class': 'td' }, p.name || '-'),
				E('td', { 'class': 'td' }, String(p.node_count || 0)),
				E('td', { 'class': 'td' }, p.updated_at || '-'),
				E('td', { 'class': 'td' }, chordUI.badge(p.alert ? _('Empty/Stale') : _('OK'), p.alert ? 'warning' : 'ok'))
			]));
		});
		(res.rules || []).forEach(function(r) {
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, 'rule'),
				E('td', { 'class': 'td' }, r.name || '-'),
				E('td', { 'class': 'td' }, String(r.rule_count || 0)),
				E('td', { 'class': 'td' }, r.updated_at || '-'),
				E('td', { 'class': 'td' }, chordUI.badge(r.alert ? _('Missing/Empty') : _('OK'), r.alert ? 'warning' : 'ok'))
			]));
		});
		var table = rows.length ? E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Type')),
				E('th', { 'class': 'th' }, _('Name')),
				E('th', { 'class': 'th' }, _('Count')),
				E('th', { 'class': 'th' }, _('Updated')),
				E('th', { 'class': 'th' }, _('Status'))
			])
		].concat(rows)) : E('div', { 'class': 'chord-muted' }, _('No proxy or rule providers reported.'));
		dom.content(this.providerHealthHost, E('div', {}, [badges, table]));
	},

	render: function(data) {
		var self = this;
		data = data || {};

		chordUI.ensureStyles();

		this.statusData = data.status || {};
		this.globalState = data.globalState || readGlobalState([]);
		this.coreUpdateInfo = null;
		this.statusNode = E('div', { 'class': 'cbi-section-node' });

		var actionBar = this.buildActionBar();
		var serviceSection = this.buildServiceControlSection();
		var downloadsSection = this.buildDownloadsSection();
		var providerHealthSection = this.buildProviderHealthSection();

		this.updateStatus(this.statusData);

		poll.add(function() {
			return chordRpc.callStatus().then(function(st) {
				self.updateStatus(st || {});
			}, function() {});
		}, 5);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Overview')),
			E('div', { 'class': 'cbi-map-descr' },
				_('View the status of the Concord proxy core, chord-helper transparent DNS tap, active profile, and firewall.')),
			actionBar,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Running Status')),
				this.statusNode
			]),
			serviceSection,
			downloadsSection,
			providerHealthSection
		]);
	},

	refreshStatus: function() {
		var self = this;
		return chordRpc.callStatus().then(function(st) {
			self.updateStatus(st || {});
			return self.statusData;
		}, function(err) {
			notify('error', _('Failed to refresh status: ') + (err && err.message ? err.message : ''));
			return self.statusData;
		});
	},

	handleSaveService: function(btn) {
		var self = this;
		var state = this.globalState || {};
		if (btn)
			btn.disabled = true;
		var wasRunning = !!(this.statusData && (this.statusData.running || this.statusData.core_running || this.statusData.concord_running));
		var prevCore = trim(getScalar(uci.get('chord', 'global', 'core'))).toLowerCase() === 'mihomo' ? 'mihomo' : 'concord';
		var targetCore = state.core === 'mihomo' ? 'mihomo' : 'concord';

		var preflight = (targetCore !== prevCore)
			? chordRpc.callSwitchCore(targetCore).then(function(res) {
				res = res || {};
				if (res.ok === false || res.error) {
					state.core = prevCore;
					if (self.coreSelectEl)
						self.coreSelectEl.value = prevCore;
					notify('error', _('Core switch rejected by pre-flight validation') + ': ' + errorText(res, targetCore));
					return false;
				}
				return true;
			})
			: Promise.resolve(true);

		return preflight.then(function(ok) {
			if (!ok)
				return null;
			uci.set('chord', 'global', 'enabled', state.enabled ? '1' : '0');
			uci.set('chord', 'global', 'profile', trim(state.profile));
			uci.set('chord', 'global', 'core', targetCore);
			return uci.save().then(function() { return applyUciChanges(); });
		}).then(function(applied) {
			if (applied === null)
				return self.refreshStatus();
			var action = !state.enabled ? 'stop' : (wasRunning ? 'restart' : 'start');
			return chordRpc.callServiceAction(action).then(function(res) {
				res = res || {};
				if (res.ok === false || res.error)
					notify('error', _('Service action failed') + ': ' + errorText(res, action));
				else
					notify('info', _('Service settings applied: ') + action);
				return self.refreshStatus();
			});
		}, function(err) {
			notify('error', _('Failed to apply service settings: ') + (err && err.message ? err.message : ''));
			return self.refreshStatus();
		}).then(function() {
			if (btn)
				btn.disabled = false;
		});
	},

	handleSaveMirror: function(btn) {
		var self = this;
		var state = this.globalState || {};
		var mirror = trim(state.github_mirror);
		if (mirror !== '' && !/^https:\/\/[^\s]+$/i.test(mirror)) {
			notify('warning', _('GitHub mirror must start with https://'));
			return Promise.resolve();
		}
		if (btn)
			btn.disabled = true;
		uci.set('chord', 'global', 'github_mirror', mirror);
		return uci.save().then(function() {
			return applyUciChanges();
		}).then(function() {
			state.github_mirror = mirror;
			notify('info', _('GitHub mirror saved.'));
		}, function(err) {
			notify('error', _('Failed to save GitHub mirror: ') + (err && err.message ? err.message : ''));
		}).then(function() {
			if (btn)
				btn.disabled = false;
		});
	},

	handleAction: function(action) {
		var self = this;
		return chordRpc.callServiceAction(action).then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Service action failed') + ': ' + errorText(res, action));
			} else {
				notify('info', _('Service action completed') + ': ' + action);
			}
			return self.refreshStatus();
		}, function(err) {
			notify('error', _('Service action failed') + ': ' + (err && err.message ? err.message : ''));
			return self.refreshStatus();
		});
	},

	handleInstallUi: function() {
		var self = this;
		return chordRpc.callInstallUi().then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Download / update Zashboard failed') + ': ' + errorText(res, ''));
			} else {
				notify('info', _('Zashboard downloaded to /etc/chord/ui'));
			}
			return self.refreshStatus();
		}, function(err) {
			notify('error', _('Download / update Zashboard failed') + ': ' + (err && err.message ? err.message : ''));
			return self.refreshStatus();
		});
	},

	handleCheckCoreUpdate: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		return chordRpc.callCheckCoreUpdate('').then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Failed to check Concord update') + ': ' + errorText(res, ''), { id: 'core-update' });
			} else {
				self.coreUpdateInfo = res;
				self.updateStatus(self.statusData || {});
				if (res.update_available) {
					notify('info', _('New Concord release available') + ': ' + (res.latest_tag || '') + ' (' + (res.asset_name || '') + ')', { id: 'core-update' });
				} else {
					notify('info', _('Concord core is already up to date') + ': ' + (res.latest_tag || res.current_version || ''), { id: 'core-update' });
				}
			}
		}, function(err) {
			notify('error', _('Failed to check Concord update') + ': ' + (err && err.message ? err.message : ''), { id: 'core-update' });
		}).then(function() {
			if (btn) btn.disabled = false;
		});
	},

	handleUpdateCore: function(btn) {
		var self = this;
		var urlInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:480px;font-family:monospace;',
			'placeholder': _('Optional custom release tarball URL (leave empty for latest GitHub release)'),
			'value': (this.coreUpdateInfo && this.coreUpdateInfo.download_url) ? this.coreUpdateInfo.download_url : ''
		});

		ui.showModal(_('Update Concord Core'), [
			E('p', {}, _('Download the latest concord-net/concord release to tmpfs, validate the current runtime configuration, atomically replace /usr/bin/concord, and restart Chord. Automatically rolls back if startup fails.')),
			E('div', { 'style': 'margin:8px 0;' }, [
				E('label', { 'style': 'display:block;margin-bottom:4px;font-weight:600;' }, _('Archive URL (optional)')),
				urlInput
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:12px;display:flex;justify-content:flex-end;gap:8px;' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': function() {
						var customUrl = (urlInput.value || '').trim();
						ui.hideModal();
						if (btn) btn.disabled = true;
						notify('info', _('Downloading and verifying Concord core update...'), { id: 'core-update' });
						chordRpc.callUpdateCore(customUrl, '').then(function(res) {
							res = res || {};
							if (res.ok === false || res.error) {
								notify('error', _('Concord core update failed') + ': ' + errorText(res, ''), { id: 'core-update' });
							} else {
								self.coreUpdateInfo = null;
								notify('info', _('Concord core updated to') + ' ' + (res.new_version || res.latest_tag || _('latest version')), { id: 'core-update' });
							}
							return self.refreshStatus();
						}, function(err) {
							notify('error', _('Concord core update failed') + ': ' + (err && err.message ? err.message : ''), { id: 'core-update' });
							return self.refreshStatus();
						}).then(function() {
							if (btn) btn.disabled = false;
						});
					}
				}, _('Start Update'))
			])
		]);
	},

	buildUiUrl: function(st) {
		var listen = (st && st.api_listen) ? String(st.api_listen) : '0.0.0.0:9090';
		var host = '';
		var port = '9090';

		if (listen.charAt(0) === '[') {
			var close = listen.indexOf(']');
			if (close > 0) {
				host = listen.substring(1, close);
				var rest = listen.substring(close + 1);
				if (rest.charAt(0) === ':')
					port = rest.substring(1);
			}
		} else {
			var sep = listen.lastIndexOf(':');
			if (sep >= 0) {
				host = listen.substring(0, sep);
				port = listen.substring(sep + 1);
			} else {
				host = listen;
			}
		}

		if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
			port = '9090';

		if (!host || host === '0.0.0.0' || host === '::')
			host = window.location.hostname || '127.0.0.1';

		if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
			host = '[' + host + ']';

		return 'http://' + host + ':' + port + '/ui/';
	},

	openUi: function(st) {
		var url = this.buildUiUrl(st);
		window.open(url, '_blank', 'noopener');
		return url;
	},

	handleOpenUi: function() {
		var self = this;
		var st = this.statusData || {};

		if (st.ui_ready) {
			this.openUi(st);
			return Promise.resolve();
		}

		notify('info', _('Zashboard is not installed yet, downloading on demand...'));
		return chordRpc.callInstallUi().then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Download Zashboard failed: ') + errorText(res, ''));
				return null;
			}
			return chordRpc.callStatus();
		}, function(err) {
			notify('error', _('Download Zashboard failed: ') + (err && err.message ? err.message : ''));
			return null;
		}).then(function(next) {
			if (!next)
				return self.refreshStatus();
			self.updateStatus(next);
			if (next.ui_ready) {
				self.openUi(next);
			} else {
				notify('error', _('Zashboard is not ready after download'));
			}
			return next;
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
