'use strict';

'require view';
'require ui';
'require dom';
'require rpc';
'require uci';
'require chord.ui as chordUi';

var callStatus = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'status',
	expect: {}
});

var callApply = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'apply'
});

var callTestCdn = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'test_cdn',
	params: ['targets', 'host'],
	timeout: 60
});

var callLogs = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'logs',
	timeout: 20
});

var PLATFORM_GROUPS = [
	{
		id: 'xbox_main',
		title: _('Xbox Main'),
		slots: [
			{ key: 'main_ip', label: _('Main IP'), host: 'assets2.xboxlive.cn' },
			{ key: 'main2_ip', label: _('Main Secondary IP'), host: 'xvcf1.xboxlive.com' }
		],
		domains: [
			'assets1.xboxlive.com',
			'assets2.xboxlive.com',
			'assets1.xboxlive.cn',
			'assets2.xboxlive.cn',
			'd1.xboxlive.com',
			'd2.xboxlive.com',
			'd1.xboxlive.cn',
			'd2.xboxlive.cn',
			'xvcf1.xboxlive.com',
			'xvcf2.xboxlive.com',
			'5.xb.delivery.microsoft.com'
		]
	},
	{
		id: 'xbox_legacy',
		title: _('Xbox Legacy'),
		slots: [
			{ key: 'legacy_ip', label: _('Legacy IP'), host: 'dlassets2.xboxlive.cn' },
			{ key: 'legacy2_ip', label: _('Legacy Secondary IP'), host: 'dlassets-ssl.xboxlive.com' }
		],
		domains: [
			'dlassets.xboxlive.com',
			'dlassets.xboxlive.cn',
			'dlassets2.xboxlive.com',
			'dlassets2.xboxlive.cn',
			'dlassets-ssl.xboxlive.com',
			'dlassets2-ssl.xboxlive.com'
		]
	},
	{
		id: 'ms_store',
		title: _('Xbox App & Microsoft Store'),
		slots: [
			{ key: 'app_ip', label: _('App / Store IP'), host: 'tlu.dl.delivery.mp.microsoft.com' }
		],
		domains: [
			'dl.delivery.mp.microsoft.com',
			'tlu.dl.delivery.mp.microsoft.com',
			'1d.tlu.dl.delivery.mp.microsoft.com'
		]
	},
	{
		id: 'playstation',
		title: _('PlayStation'),
		slots: [
			{ key: 'ps_ip', label: _('PlayStation IP'), host: 'gst.prod.dl.playstation.net' }
		],
		domains: [
			'gst.prod.dl.playstation.net',
			'gs2.ww.prod.dl.playstation.net',
			'zeus.dl.playstation.net',
			'ares.dl.playstation.net'
		]
	},
	{
		id: 'nintendo',
		title: _('Nintendo Switch'),
		slots: [
			{ key: 'ns_ip', label: _('Nintendo Switch IP'), host: 'atum.hac.lp1.d4c.nintendo.net' }
		],
		domains: [
			'atum.hac.lp1.d4c.nintendo.net',
			'nemof.*.srv.nintendo.net',
			'ctest-*.cdn.nintendo.net'
		]
	},
	{
		id: 'ea',
		title: _('EA'),
		slots: [
			{ key: 'ea_ip', label: _('EA IP'), host: 'origin-a.akamaihd.net' }
		],
		domains: [
			'origin-a.akamaihd.net'
		]
	},
	{
		id: 'battlenet',
		title: _('Battle.net'),
		slots: [
			{ key: 'battle_ip', label: _('Battle.net IP'), host: 'downloader.battle.net' }
		],
		domains: [
			'blzddist1-a.akamaihd.net',
			'downloader.battle.net',
			'us.cdn.blizzard.com',
			'eu.cdn.blizzard.com',
			'kr.cdn.blizzard.com'
		]
	}
];

function trim(s) {
	return String(s == null ? '' : s).trim();
}

function toBool(v, def) {
	if (v == null || v === '')
		return !!def;
	if (typeof v === 'boolean')
		return v;
	var s = trim(v).toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

function toList(v) {
	if (v == null || v === '')
		return [];
	if (Array.isArray(v))
		return v.map(trim).filter(function(x) { return x.length > 0; });
	return String(v).split(/\r?\n/).map(trim).filter(function(x) { return x.length > 0; });
}

function listToText(v) {
	return toList(v).join('\n');
}

function isIpv4(s) {
	var parts = trim(s).split('.');
	if (parts.length !== 4)
		return false;
	for (var i = 0; i < 4; i++) {
		if (!/^[0-9]{1,3}$/.test(parts[i]))
			return false;
		var n = parseInt(parts[i], 10);
		if (n < 0 || n > 255)
			return false;
		if (parts[i].length > 1 && parts[i].charAt(0) === '0')
			return false;
	}
	return true;
}

function isMac(s) {
	return /^[0-9A-Fa-f]{2}([:\-][0-9A-Fa-f]{2}){5}$/.test(trim(s));
}

function validClientEntry(v) {
	return isIpv4(v) || isMac(v);
}

function validCustomHost(line) {
	var idx = line.indexOf('=');
	if (idx <= 0)
		return false;
	var dom = trim(line.substring(0, idx)).toLowerCase();
	var ip = trim(line.substring(idx + 1));
	if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(dom) || dom.indexOf('..') >= 0)
		return false;
	return isIpv4(ip);
}

function unwrapResult(res) {
	if (typeof res === 'string') {
		try {
			res = JSON.parse(res);
		} catch (e) {
			return res;
		}
	}
	if (res && typeof res === 'object' && !Array.isArray(res) &&
	    Object.prototype.hasOwnProperty.call(res, 'result') &&
	    res.result != null && Object.keys(res).length <= 2)
		return res.result;
	return res;
}

function normalizeArray(res) {
	res = unwrapResult(res);
	if (Array.isArray(res))
		return res;
	if (res && Array.isArray(res.items))
		return res.items;
	if (res && Array.isArray(res.result))
		return res.result;
	return [];
}

function errText(e) {
	if (!e)
		return _('Unknown error');
	if (typeof e === 'string')
		return e;
	if (e.message)
		return e.message;
	if (e.error)
		return e.error;
	try {
		return JSON.stringify(e);
	} catch (err) {
		return String(e);
	}
}

function notify(type, message) {
	ui.addNotification(null, E('p', {}, message), type);
}

function inputStyle(maxWidth) {
	return 'max-width:' + maxWidth + ';width:100%;box-sizing:border-box;';
}

function buildTextInput(value, onInput, style, placeholder) {
	var input = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'placeholder': placeholder || '',
		'style': style || ''
	});
	input.value = value == null ? '' : String(value);
	input.addEventListener('input', function() {
		onInput(input.value);
	});
	return input;
}

function buildTextarea(value, onInput, maxWidth, rows) {
	var ta = E('textarea', {
		'class': 'cbi-input-textarea',
		'rows': String(rows || 5),
		'style': 'width:100%;max-width:' + maxWidth + ';box-sizing:border-box;font-family:monospace;'
	});
	ta.value = value == null ? '' : String(value);
	ta.addEventListener('input', function() {
		onInput(ta.value);
	});
	return ta;
}

function buildCheckbox(checked, onChange, label) {
	var input = E('input', {
		'type': 'checkbox',
		'style': 'margin:0;'
	});
	input.checked = !!checked;
	input.addEventListener('change', function() {
		onChange(input.checked);
	});
	return E('label', {
		'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;'
	}, [input, E('span', {}, label)]);
}

function fieldBlock(label, control, hint) {
	var children = [
		E('div', { 'style': 'font-weight:600;margin-bottom:3px;' }, label),
		control
	];
	if (hint)
		children.push(E('div', { 'class': 'cbi-value-description', 'style': 'margin-top:3px;' }, hint));
	return E('div', { 'style': 'margin:8px 0;' }, children);
}

function pickFastest(results) {
	var best = null;
	(results || []).forEach(function(r) {
		if (!r || !r.ok)
			return;
		var lat = Number(r.latency_ms);
		if (!isFinite(lat) || lat < 0)
			return;
		if (!best || lat < Number(best.latency_ms))
			best = r;
	});
	return best;
}

function formatTime(ts) {
	var n = Number(ts);
	if (!isFinite(n) || n <= 0)
		return '-';
	var d = new Date(n * 1000);
	try {
		return d.toLocaleString();
	} catch (e) {
		return d.toISOString();
	}
}

return view.extend({
	data: null,
	status: null,
	statusNode: null,
	applying: false,
	applyBtn: null,
	platformInputs: null,
	testState: null,
	logs: null,
	logsLoaded: false,
	logsLoading: false,
	logsError: '',
	logsPage: 1,
	logsPageSize: 25,
	logsFilter: '',
	logsTableNode: null,
	logsPagerNode: null,
	logsCountNode: null,
	logsRefreshBtn: null,

	load: function() {
		return Promise.all([
			uci.load('chord_xbox'),
			callStatus().catch(function() { return {}; })
		]).then(function(res) {
			return {
				status: unwrapResult(res[1]) || {},
				config: this.readConfig()
			};
		}.bind(this));
	},

	readConfig: function() {
		var cfg = {};
		cfg.enabled = toBool(uci.get('chord_xbox', 'main', 'enabled'), false);
		cfg.mode = trim(uci.get('chord_xbox', 'main', 'mode')) === 'client' ? 'client' : 'global';
		var port = trim(uci.get('chord_xbox', 'main', 'dns_port'));
		cfg.dns_port = (/^[0-9]+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535) ? port : '15353';
		cfg.filter_aaaa = toBool(uci.get('chord_xbox', 'main', 'filter_aaaa'), false);
		cfg.cn_cname_redirect = toBool(uci.get('chord_xbox', 'main', 'cn_cname_redirect'), true);

		PLATFORM_GROUPS.forEach(function(group) {
			group.slots.forEach(function(slot) {
				cfg[slot.key] = trim(uci.get('chord_xbox', 'main', slot.key));
			});
		});

		cfg.clients_text = listToText(uci.get('chord_xbox', 'main', 'clients'));
		cfg.custom_hosts_text = listToText(uci.get('chord_xbox', 'main', 'custom_hosts'));
		return cfg;
	},

	render: function(data) {
		chordUi.ensureStyles();

		this.data = (data && data.config) || this.readConfig();
		this.status = (data && data.status) || {};
		this.logs = [];
		this.logsLoaded = false;
		this.logsLoading = false;
		this.logsError = '';
		this.logsPage = 1;
		this.logsPageSize = 25;
		this.logsFilter = '';
		this.logsTableNode = null;
		this.logsPagerNode = null;
		this.logsCountNode = null;
		this.logsRefreshBtn = null;
		this.platformInputs = {};
		this.testState = null;
		this.ensureTestState();

		this.statusNode = E('div', { 'class': 'chord-stat-strip' });
		this.renderStatus();

		var self = this;
		var toolbar = this.buildToolbar();
		var tabs = chordUi.tabs([
			{
				key: 'platforms',
				label: _('Platform CDN & IPs'),
				content: function() { return self.buildPlatformsPane(); }
			},
			{
				key: 'mode',
				label: _('Mode & Device Scope'),
				content: function() { return self.buildModePane(); }
			},
			{
				key: 'speed',
				label: _('CDN Speed Test'),
				content: function() { return self.buildSpeedPane(); }
			},
			{
				key: 'logs',
				label: _('CDN Hit Logs'),
				content: function() { return self.buildLogsPane(); }
			}
		], 'platforms', function(key) {
			if (key === 'logs' && !self.logsLoaded)
				self.loadLogs(false);
			if (key === 'speed')
				self.syncAllTestCandidates();
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Game CDN Accelerator')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Accelerate Xbox, Microsoft Store, PlayStation, Nintendo Switch, EA and Battle.net game CDN downloads by steering catalog hostnames to low-latency IP addresses.')),
			toolbar,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', { 'style': 'margin-top:0;' }, _('Addon Status')),
				this.statusNode
			]),
			E('div', { 'class': 'cbi-section' }, [tabs])
		]);
	},

	buildToolbar: function() {
		var self = this;
		this.applyBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() { return self.handleApply(); }
		}, _('Save & Apply'));
		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.refreshStatus(true); }
		}, _('Refresh Status'));
		return E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0 12px 0;'
		}, [this.applyBtn, refreshBtn]);
	},

	renderStatus: function() {
		if (!this.statusNode)
			return;
		var st = this.status || {};
		var enabled = !!st.enabled;
		var clientMode = st.mode === 'client';
		var nodes = [
			chordUi.badge(enabled ? _('Enabled') : _('Disabled'), enabled ? 'ok' : 'neutral'),
			chordUi.badge(clientMode ? _('Client-scoped') : _('Global'), clientMode ? 'direct' : 'addon'),
			chordUi.badge(st.running ? _('Running') : _('Stopped'), st.running ? 'ok' : 'warning'),
			E('span', { 'style': 'font-size:90%;' }, _('Active hosts') + ': ' + (st.active_hosts_count != null ? st.active_hosts_count : 0)),
			E('span', { 'style': 'font-size:90%;' }, _('Active clients') + ': ' + (st.active_clients != null ? st.active_clients : 0)),
			chordUi.badge(_('nftables') + ' ' + (st.nft_active ? _('Active') : _('Inactive')), st.nft_active ? 'ok' : 'neutral'),
			chordUi.badge(_('Overrides') + ' ' + (st.override_active ? _('Active') : _('Inactive')), st.override_active ? 'ok' : 'neutral')
		];
		dom.content(this.statusNode, nodes);
	},

	refreshStatus: function(showNotify) {
		var self = this;
		return callStatus().then(function(res) {
			self.status = unwrapResult(res) || {};
			self.renderStatus();
			if (showNotify)
				notify('info', _('Status refreshed.'));
		}, function(err) {
			if (showNotify)
				notify('error', _('Failed to refresh status: ') + errText(err));
		});
	},

	buildPlatformsPane: function() {
		var self = this;
		this.platformInputs = {};

		var cards = PLATFORM_GROUPS.map(function(group) {
			var fields = group.slots.map(function(slot) {
				var input = buildTextInput(self.data[slot.key], function(v) {
					self.data[slot.key] = trim(v);
					self.syncCandidatesFromConfig(group.id);
				}, inputStyle('180px'), '0.0.0.0');
				self.platformInputs[slot.key] = input;
				return fieldBlock(slot.label, input, _('IPv4 address for this platform CDN. Leave empty to disable.'));
			});
			var domainsNode = E('details', { 'style': 'margin-top:4px;' }, [
				E('summary', { 'style': 'cursor:pointer;font-size:88%;opacity:0.8;' },
					_('Catalog domains') + ' (' + group.domains.length + ')'),
				E('div', {
					'style': 'margin-top:4px;font-family:monospace;font-size:82%;line-height:1.55;word-break:break-all;opacity:0.85;'
				}, group.domains.join(', '))
			]);
			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.3);border-radius:6px;padding:10px 12px;'
			}, [E('h4', { 'style': 'margin:0 0 4px 0;' }, group.title)].concat(fields, [domainsNode]));
		});

		var cnCheck = buildCheckbox(this.data.cn_cname_redirect, function(v) {
			self.data.cn_cname_redirect = v;
		}, _('Redirect Xbox .com CDN hostnames to matching .cn CNAMEs'));

		var customTa = buildTextarea(this.data.custom_hosts_text, function(v) {
			self.data.custom_hosts_text = v;
		}, chordUi.WIDTH.LONG, 5);

		return E('div', {}, [
			E('div', {
				'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:10px;'
			}, cards),
			E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.3);border-radius:6px;padding:10px 12px;margin-top:10px;'
			}, [
				E('h4', { 'style': 'margin:0 0 4px 0;' }, _('Host Override Options')),
				fieldBlock(_('CN CNAME redirect'), cnCheck,
					_('When enabled, Xbox .com hostnames that have a .cn counterpart resolve through the .cn CNAME.')),
				fieldBlock(_('Custom hosts'), customTa,
					_('One entry per line in domain=IPv4 format. Custom entries override catalog domains.'))
			])
		]);
	},

	buildModePane: function() {
		var self = this;

		var enabledCheck = buildCheckbox(this.data.enabled, function(v) {
			self.data.enabled = v;
		}, _('Enable Game CDN Accelerator'));

		var modeSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'max-width:420px;width:100%;box-sizing:border-box;'
		}, [
			E('option', { 'value': 'global' }, _('Global (all devices, via Chord override drop-in)')),
			E('option', { 'value': 'client' }, _('Client-scoped (selected devices, via dnsmasq and nftables)'))
		]);
		modeSelect.value = this.data.mode;
		modeSelect.addEventListener('change', function() {
			self.data.mode = modeSelect.value === 'client' ? 'client' : 'global';
		});

		var portInput = buildTextInput(this.data.dns_port, function(v) {
			self.data.dns_port = trim(v);
		}, inputStyle(chordUi.WIDTH.PORT), '15353');

		var filterCheck = buildCheckbox(this.data.filter_aaaa, function(v) {
			self.data.filter_aaaa = v;
		}, _('Filter AAAA (IPv6) DNS answers in client mode'));

		var clientsTa = buildTextarea(this.data.clients_text, function(v) {
			self.data.clients_text = v;
		}, chordUi.WIDTH.MEDIUM, 5);

		return E('div', {}, [
			E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.3);border-radius:6px;padding:10px 12px;'
			}, [
				E('h4', { 'style': 'margin:0 0 4px 0;' }, _('Activation')),
				fieldBlock(_('Enable addon'), enabledCheck),
				fieldBlock(_('Operating mode'), modeSelect, E('div', {}, [
					E('p', { 'style': 'margin:4px 0;' },
						_('Global mode writes Chord host overrides and direct rules for all devices. No extra daemon is started.')),
					E('p', { 'style': 'margin:4px 0;' },
						_('Client-scoped mode starts a dedicated dnsmasq instance and redirects only the listed clients to it. Other devices keep Chord defaults.'))
				])),
				fieldBlock(_('Client DNS port'), portInput,
					_('Local port used by the dedicated dnsmasq instance in client mode (default 15353).')),
				fieldBlock(_('IPv6 filtering'), filterCheck,
					_('Drop AAAA answers in the dedicated dnsmasq instance to prefer IPv4 CDN paths.'))
			]),
			E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.3);border-radius:6px;padding:10px 12px;margin-top:10px;'
			}, [
				E('h4', { 'style': 'margin:0 0 4px 0;' }, _('Device Scope')),
				fieldBlock(_('Client list'), clientsTa,
					_('One IPv4 address or MAC address per line. Only used in client mode. Client-scoped mode requires at least one client address.')),
				E('div', { 'class': 'cbi-value-description' },
					_('In global mode this list is ignored because all devices use the Chord override drop-in.'))
			])
		]);
	},

	ensureTestState: function() {
		if (this.testState)
			return;
		var self = this;
		this.testState = {};
		PLATFORM_GROUPS.forEach(function(group) {
			var candidates = self.collectConfiguredIps(group).join('\n');
			self.testState[group.id] = {
				host: group.slots[0].host,
				candidates: candidates,
				candidatesDirty: false,
				results: null,
				testing: false,
				buttons: [],
				resultNode: null,
				candidatesEl: null
			};
		});
	},

	collectConfiguredIps: function(group) {
		var ips = [];
		group.slots.forEach(function(slot) {
			var v = trim(this.data[slot.key]);
			if (isIpv4(v) && ips.indexOf(v) < 0)
				ips.push(v);
		}, this);
		return ips;
	},

	syncCandidatesFromConfig: function(groupId) {
		if (!this.testState || !this.data)
			return;
		var group = null;
		PLATFORM_GROUPS.forEach(function(g) {
			if (g.id === groupId)
				group = g;
		});
		if (!group)
			return;
		var ts = this.testState[groupId];
		if (!ts || ts.candidatesDirty)
			return;
		ts.candidates = this.collectConfiguredIps(group).join('\n');
		if (ts.candidatesEl)
			ts.candidatesEl.value = ts.candidates;
	},

	syncAllTestCandidates: function() {
		var self = this;
		PLATFORM_GROUPS.forEach(function(group) {
			self.syncCandidatesFromConfig(group.id);
		});
	},

	buildSpeedPane: function() {
		var self = this;
		this.ensureTestState();

		var cards = PLATFORM_GROUPS.map(function(group) {
			var ts = self.testState[group.id];
			var hostInput = buildTextInput(ts.host, function(v) {
				ts.host = trim(v);
			}, inputStyle(chordUi.WIDTH.MEDIUM), group.slots[0].host);

			var candidatesTa = buildTextarea(ts.candidates, function(v) {
				ts.candidates = v;
				ts.candidatesDirty = true;
			}, chordUi.WIDTH.SHORT, 4);
			ts.candidatesEl = candidatesTa;

			var testBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { return self.runCdnTest(group, false); }
			}, _('Test'));
			var applyBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-positive',
				'click': function() { return self.runCdnTest(group, true); }
			}, _('Test & Apply Fastest'));
			ts.buttons = [testBtn, applyBtn];
			ts.resultNode = E('div', { 'style': 'margin-top:6px;' });
			self.renderTestResults(group);

			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.3);border-radius:6px;padding:10px 12px;'
			}, [
				E('h4', { 'style': 'margin:0 0 4px 0;' }, group.title),
				fieldBlock(_('Test host (Host header and SNI)'), hostInput),
				fieldBlock(_('Candidate IPv4 addresses (one per line)'), candidatesTa),
				E('div', {
					'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;'
				}, [testBtn, applyBtn]),
				ts.resultNode
			]);
		});

		return E('div', {}, [
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-bottom:8px;' },
				_('Measures TCP and HTTP connect latency to each candidate IP for the selected CDN hostname. Test and Apply Fastest writes the fastest reachable IP to the platform primary IP field and restarts the addon.')),
			E('div', {
				'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px;'
			}, cards)
		]);
	},

	setTestButtonsDisabled: function(ts, disabled) {
		(ts.buttons || []).forEach(function(btn) {
			btn.disabled = !!disabled;
		});
	},

	runCdnTest: function(group, applyFastest) {
		var self = this;
		var ts = this.testState && this.testState[group.id];
		if (!ts || ts.testing)
			return Promise.resolve();

		var seen = {};
		var candidates = String(ts.candidates || '').split(/\r?\n/).map(trim).filter(function(x) {
			if (!isIpv4(x) || seen[x])
				return false;
			seen[x] = true;
			return true;
		});
		if (!candidates.length) {
			notify('error', _('Enter at least one valid IPv4 address to test.'));
			return Promise.resolve();
		}

		var host = trim(ts.host) || group.slots[0].host;
		if (!/^[A-Za-z0-9._-]+$/.test(host)) {
			notify('error', _('Enter a valid test hostname.'));
			return Promise.resolve();
		}

		ts.testing = true;
		ts.results = null;
		this.setTestButtonsDisabled(ts, true);
		if (ts.resultNode)
			dom.content(ts.resultNode, E('div', { 'style': 'opacity:0.8;font-size:90%;margin-top:6px;' }, _('Testing...')));

		return callTestCdn(candidates, host).then(function(res) {
			ts.results = normalizeArray(res);
			ts.testing = false;
			self.setTestButtonsDisabled(ts, false);
			self.renderTestResults(group);

			if (applyFastest) {
				var best = pickFastest(ts.results);
				if (!best) {
					notify('error', _('No reachable target IP found.'));
					return;
				}
				return self.applyFastestIp(group, best.ip);
			}
		}, function(err) {
			ts.testing = false;
			self.setTestButtonsDisabled(ts, false);
			self.renderTestResults(group);
			notify('error', _('CDN speed test failed: ') + errText(err));
		});
	},

	renderTestResults: function(group) {
		var ts = this.testState && this.testState[group.id];
		if (!ts || !ts.resultNode)
			return;

		if (ts.testing) {
			dom.content(ts.resultNode, E('div', { 'style': 'opacity:0.8;font-size:90%;margin-top:6px;' }, _('Testing...')));
			return;
		}
		if (ts.results == null) {
			dom.content(ts.resultNode, E('div', { 'style': 'opacity:0.65;font-size:88%;margin-top:6px;' }, _('No test results yet.')));
			return;
		}
		if (!ts.results.length) {
			dom.content(ts.resultNode, E('div', { 'style': 'opacity:0.75;font-size:88%;margin-top:6px;' }, _('No valid target IP was tested.')));
			return;
		}

		var best = pickFastest(ts.results);
		var sorted = ts.results.slice().sort(function(a, b) {
			if (!!a.ok !== !!b.ok)
				return a.ok ? -1 : 1;
			return Number(a.latency_ms || 0) - Number(b.latency_ms || 0);
		});

		var rows = sorted.map(function(r) {
			var ok = !!r.ok;
			var lat = Number(r.latency_ms);
			var cells = [
				E('td', { 'style': 'font-family:monospace;' }, String(r.ip || '-')),
				E('td', {}, chordUi.badge(ok ? _('OK') : _('Failed'), ok ? 'ok' : 'error')),
				E('td', {}, ok && isFinite(lat) ? (Math.round(lat) + ' ' + _('ms')) : '-'),
				E('td', {}, r.http_code != null ? String(r.http_code) : '-'),
				E('td', {}, (best && r === best) ? chordUi.badge(_('Fastest'), 'addon') : '')
			];
			return E('tr', {}, cells);
		});

		var table = E('table', { 'class': 'chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('IP')),
				E('th', {}, _('Result')),
				E('th', {}, _('Latency')),
				E('th', {}, _('HTTP Code')),
				E('th', {}, _('Best'))
			])),
			E('tbody', {}, rows)
		]);
		dom.content(ts.resultNode, table);
	},

	applyFastestIp: function(group, ip) {
		var self = this;
		var slot = group.slots[0];
		this.data[slot.key] = ip;
		if (this.platformInputs && this.platformInputs[slot.key])
			this.platformInputs[slot.key].value = ip;
		if (this.testState && this.testState[group.id])
			this.testState[group.id].candidatesDirty = false;
		this.syncCandidatesFromConfig(group.id);
		return this.applyConfig(_('Applied fastest IP ') + ip + _(' to ') + group.title + '.');
	},

	validateConfig: function() {
		var d = this.data;
		var port = trim(d.dns_port);
		if (!/^[0-9]+$/.test(port) || parseInt(port, 10) < 1 || parseInt(port, 10) > 65535)
			return Promise.reject(new Error(_('DNS port must be an integer between 1 and 65535.')));

		var clients = toList(d.clients_text);
		for (var i = 0; i < clients.length; i++) {
			if (!validClientEntry(clients[i]))
				return Promise.reject(new Error(_('Each client entry must be an IPv4 address or MAC address: ') + clients[i]));
		}

		var hosts = toList(d.custom_hosts_text);
		for (var j = 0; j < hosts.length; j++) {
			if (!validCustomHost(hosts[j]))
				return Promise.reject(new Error(_('Each custom host entry must use domain=IPv4 format: ') + hosts[j]));
		}

		for (var g = 0; g < PLATFORM_GROUPS.length; g++) {
			var group = PLATFORM_GROUPS[g];
			for (var s = 0; s < group.slots.length; s++) {
				var slot = group.slots[s];
				var v = trim(d[slot.key]);
				if (v && !isIpv4(v))
					return Promise.reject(new Error(_('Invalid IPv4 address: ') + slot.label + ' (' + v + ')'));
			}
		}
		return Promise.resolve();
	},

	saveConfig: function() {
		var self = this;
		return this.validateConfig().then(function() {
			var d = self.data;
			var clients = toList(d.clients_text);
			var customHosts = toList(d.custom_hosts_text);

			uci.set('chord_xbox', 'main', 'enabled', d.enabled ? '1' : '0');
			uci.set('chord_xbox', 'main', 'mode', d.mode === 'client' ? 'client' : 'global');
			uci.set('chord_xbox', 'main', 'dns_port', trim(d.dns_port) || '15353');
			uci.set('chord_xbox', 'main', 'filter_aaaa', d.filter_aaaa ? '1' : '0');
			uci.set('chord_xbox', 'main', 'cn_cname_redirect', d.cn_cname_redirect ? '1' : '0');

			PLATFORM_GROUPS.forEach(function(group) {
				group.slots.forEach(function(slot) {
					uci.set('chord_xbox', 'main', slot.key, trim(d[slot.key]));
				});
			});

			uci.set('chord_xbox', 'main', 'clients', clients.length ? clients : '');
			uci.set('chord_xbox', 'main', 'custom_hosts', customHosts.length ? customHosts : '');
			return uci.save();
		});
	},

	applyConfig: function(successMessage) {
		var self = this;
		if (this.applying)
			return Promise.resolve();
		this.applying = true;
		if (this.applyBtn)
			this.applyBtn.disabled = true;

		return this.saveConfig().then(function() {
			return callApply();
		}).then(function(res) {
			res = unwrapResult(res) || {};
			if (res.ok === false || res.error)
				notify('error', _('Apply failed: ') + errText(res));
			else if (successMessage)
				notify('info', successMessage);
			return self.refreshStatus(false);
		}).catch(function(err) {
			notify('error', _('Apply failed: ') + errText(err));
			return self.refreshStatus(false);
		}).then(function() {
			self.applying = false;
			if (self.applyBtn)
				self.applyBtn.disabled = false;
		});
	},

	handleApply: function() {
		return this.applyConfig(_('Configuration applied.'));
	},

	buildLogsPane: function() {
		var self = this;
		var filterInput = buildTextInput(this.logsFilter, function(v) {
			self.logsFilter = trim(v);
			self.logsPage = 1;
			self.renderLogsTable();
		}, inputStyle(chordUi.WIDTH.SHORT), _('Filter by domain or client'));
		filterInput.style.maxWidth = '220px';

		if (!this.logsFilter)
			filterInput.value = '';

		this.logsRefreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.loadLogs(true); }
		}, _('Refresh Logs'));

		this.logsCountNode = E('span', { 'style': 'font-size:90%;opacity:0.8;' }, '');
		this.logsTableNode = E('div', { 'style': 'margin-top:8px;overflow-x:auto;' });
		this.logsPagerNode = E('div', {}, '');

		this.renderLogsTable();

		return E('div', {}, [
			E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;'
			}, [filterInput, this.logsRefreshBtn, this.logsCountNode]),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-top:4px;' },
				_('Recent DNS queries from the Chord DNS tap filtered to game CDN catalog domains.')),
			this.logsTableNode,
			this.logsPagerNode
		]);
	},

	loadLogs: function(force) {
		var self = this;
		if (this.logsLoading)
			return Promise.resolve();
		if (!force && this.logsLoaded)
			return Promise.resolve();

		this.logsLoaded = true;
		this.logsLoading = true;
		this.logsError = '';
		if (this.logsRefreshBtn)
			this.logsRefreshBtn.disabled = true;
		this.renderLogsTable();

		return callLogs().then(function(res) {
			res = unwrapResult(res) || {};
			self.logs = Array.isArray(res.items) ? res.items : [];
			self.logsPage = 1;
			self.logsLoading = false;
			if (self.logsRefreshBtn)
				self.logsRefreshBtn.disabled = false;
			self.renderLogsTable();
		}, function(err) {
			self.logs = [];
			self.logsError = errText(err);
			self.logsLoading = false;
			if (self.logsRefreshBtn)
				self.logsRefreshBtn.disabled = false;
			self.renderLogsTable();
		});
	},

	filteredLogs: function() {
		var f = trim(this.logsFilter).toLowerCase();
		var list = this.logs || [];
		if (!f)
			return list;
		return list.filter(function(item) {
			if (!item)
				return false;
			var domain = String(item.domain || '').toLowerCase();
			var client = String(item.client_name || '').toLowerCase() + ' ' + String(item.client_ip || '').toLowerCase();
			return domain.indexOf(f) >= 0 || client.indexOf(f) >= 0;
		});
	},

	renderLogsTable: function() {
		if (!this.logsTableNode)
			return;

		var self = this;
		var filtered = this.filteredLogs();
		var total = filtered.length;
		var pageSize = this.logsPageSize || 25;
		var pageCount = Math.max(1, Math.ceil(total / pageSize));
		if (this.logsPage > pageCount)
			this.logsPage = pageCount;
		if (this.logsPage < 1)
			this.logsPage = 1;
		var page = this.logsPage;
		var start = (page - 1) * pageSize;
		var rows = filtered.slice(start, start + pageSize);

		if (this.logsCountNode)
			this.logsCountNode.textContent = _('Matching entries') + ': ' + total + (this.logsLoading ? ' / ' + _('Loading...') : '');

		var tbody;
		if (this.logsLoading) {
			tbody = E('tr', {}, E('td', { 'colspan': '7', 'style': 'opacity:0.75;' }, _('Loading...')));
		} else if (this.logsError) {
			tbody = E('tr', {}, E('td', { 'colspan': '7', 'style': 'color:#b71c1c;' }, _('Failed to load logs: ') + this.logsError));
		} else if (!rows.length) {
			tbody = E('tr', {}, E('td', { 'colspan': '7', 'style': 'opacity:0.7;' }, _('No matching game CDN DNS queries.')));
		} else {
			tbody = rows.map(function(item) {
				var status = String(item.status || '');
				var variant = status === 'ok' ? 'ok' : (status === 'blocked' ? 'block' : 'neutral');
				var statusLabel = status === 'ok' ? _('ok') : (status === 'blocked' ? _('blocked') : status);
				var answers = Array.isArray(item.answers) ? item.answers.join(', ') : String(item.answers == null ? '' : item.answers);
				var latency = Number(item.latency_us);
				var latText = isFinite(latency) && latency >= 0 ? (latency / 1000).toFixed(1) + ' ' + _('ms') : '-';
				var clientText = item.client_name ? (String(item.client_name) + ' (' + String(item.client_ip || '') + ')') : String(item.client_ip || '-');
				return E('tr', {}, [
					E('td', { 'style': 'white-space:nowrap;' }, formatTime(item.ts)),
					E('td', { 'style': 'white-space:nowrap;' }, clientText),
					E('td', { 'style': 'font-family:monospace;word-break:break-all;' }, String(item.domain || '-')),
					E('td', {}, String(item.qtype || '-')),
					E('td', {}, statusLabel ? chordUi.badge(statusLabel, variant) : '-'),
					E('td', { 'style': 'font-family:monospace;font-size:85%;word-break:break-all;' }, answers || '-'),
					E('td', { 'style': 'white-space:nowrap;' }, latText)
				]);
			});
		}

		var table = E('table', { 'class': 'chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('Time')),
				E('th', {}, _('Client')),
				E('th', {}, _('Domain')),
				E('th', {}, _('Type')),
				E('th', {}, _('Status')),
				E('th', {}, _('Answers')),
				E('th', {}, _('Latency'))
			])),
			E('tbody', {}, tbody)
		]);
		dom.content(this.logsTableNode, table);

		if (this.logsPagerNode) {
			dom.content(this.logsPagerNode, chordUi.pager(total, page, pageSize, function(nextPage) {
				self.logsPage = nextPage;
				self.renderLogsTable();
			}, function(nextSize) {
				self.logsPageSize = nextSize;
				self.logsPage = 1;
				self.renderLogsTable();
			}));
		}
	}
});
