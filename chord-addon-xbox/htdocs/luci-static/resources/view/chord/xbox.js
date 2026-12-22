'use strict';

'require view';
'require ui';
'require dom';
'require rpc';
'require uci';
'require poll';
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
	params: ['targets', 'host', 'platform'],
	timeout: 60
});

var callImportCandidates = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'import_candidates',
	params: ['group', 'source'],
	timeout: 30
});

var callAutoSelect = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'auto_select',
	params: ['group', 'dry_run'],
	timeout: 180
});

var callLogs = rpc.declare({
	object: 'luci.chord.xbox',
	method: 'logs',
	timeout: 20
});

var SPEED_BATCH_SIZE = 4;

var PLATFORM_GROUPS = [
	{
		id: 'xbox_main',
		title: _('Xbox Main Downloads (Series X|S / One)'),
		enableKey: 'enable_main',
		slots: [
			{ key: 'main_ip', label: _('Primary IP'), host: 'assets2.xboxlive.cn' },
			{ key: 'main2_ip', label: _('Backup IP'), host: 'xvcf1.xboxlive.com' }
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
		title: _('Xbox Legacy Downloads (Xbox 360 / Classic)'),
		enableKey: 'enable_legacy',
		slots: [
			{ key: 'legacy_ip', label: _('Primary IP'), host: 'dlassets2.xboxlive.cn' },
			{ key: 'legacy2_ip', label: _('Backup IP'), host: 'dlassets-ssl.xboxlive.com' }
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
		title: _('Microsoft Store (PC Apps & Updates)'),
		enableKey: 'enable_ms_store',
		slots: [
			{ key: 'app_ip', label: _('Primary IP'), host: 'tlu.dl.delivery.mp.microsoft.com' },
			{ key: 'app2_ip', label: _('Backup IP'), host: 'tlu.dl.delivery.mp.microsoft.com' }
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
		enableKey: 'enable_ps',
		slots: [
			{ key: 'ps_ip', label: _('Primary IP'), host: 'gst.prod.dl.playstation.net' },
			{ key: 'ps2_ip', label: _('Backup IP'), host: 'gst.prod.dl.playstation.net' }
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
		enableKey: 'enable_ns',
		slots: [
			{ key: 'ns_ip', label: _('Primary IP'), host: 'ctest-dl-lp1.cdn.nintendo.net' },
			{ key: 'ns2_ip', label: _('Backup IP'), host: 'ctest-dl-lp1.cdn.nintendo.net' }
		],
		domains: [
			'atum.hac.lp1.d4c.nintendo.net',
			'nemof.hac.lp1.nemo.srv.nintendo.net',
			'ctest-ul.p01.lp1.ctest.srv.nintendo.net',
			'ctest-dl.p01.lp1.ctest.srv.nintendo.net',
			'ctest-ul-lp1.cdn.nintendo.net',
			'ctest-dl-lp1.cdn.nintendo.net'
		]
	},
	{
		id: 'ea',
		title: _('EA'),
		enableKey: 'enable_ea',
		slots: [
			{ key: 'ea_ip', label: _('Primary IP'), host: 'origin-a.akamaihd.net' },
			{ key: 'ea2_ip', label: _('Backup IP'), host: 'origin-a.akamaihd.net' }
		],
		domains: [
			'origin-a.akamaihd.net'
		]
	},
	{
		id: 'battlenet',
		title: _('Battle.net'),
		enableKey: 'enable_battle',
		slots: [
			{ key: 'battle_ip', label: _('Primary IP'), host: 'blzddist1-a.akamaihd.net' },
			{ key: 'battle2_ip', label: _('Backup IP'), host: 'blzddist1-a.akamaihd.net' }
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

var activeNotifications = [];

function dismissNotifications() {
	while (activeNotifications.length) {
		var node = activeNotifications.pop();
		try {
			if (node && typeof node.remove === 'function')
				node.remove();
		} catch (e) {}
	}
}

function notify(type, message, opts) {
	dismissNotifications();
	var t = type || 'info';
	var node;
	if (typeof chordUi !== 'undefined' && chordUi && typeof chordUi.notify === 'function') {
		node = chordUi.notify(t, message, opts);
	} else if (typeof ui.addTimeLimitedNotification === 'function') {
		node = ui.addTimeLimitedNotification(null, E('p', {}, message), (t === 'error' ? 8000 : 4000), t);
	} else {
		node = ui.addNotification(null, E('p', {}, message), t);
	}
	if (node)
		activeNotifications.push(node);
	return node;
}

function formatSpeed(kbps) {
	var n = Number(kbps);
	if (!isFinite(n) || n <= 0)
		return '-';
	var kbs = n / 8;
	if (kbs >= 1024)
		return (kbs / 1024).toFixed(2) + ' ' + _('MB/s');
	if (kbs >= 100)
		return Math.round(kbs) + ' ' + _('KB/s');
	return kbs.toFixed(1) + ' ' + _('KB/s');
}

function formatSpeedMBs(kbps) {
	var n = Number(kbps);
	if (!isFinite(n) || n <= 0)
		return '';
	var mbs = (n / 8) / 1024;
	return (mbs >= 10 ? mbs.toFixed(1) : mbs.toFixed(2)) + ' ' + _('MB/s');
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
	var children = [input];
	if (label)
		children.push(E('span', {}, label));
	return E('label', {
		'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;'
	}, children);
}

function fieldRow(title, control, hint) {
	var fieldChildren = [control];
	if (hint)
		fieldChildren.push(E('div', { 'class': 'cbi-value-description' }, hint));
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title' }, title),
		E('div', { 'class': 'cbi-value-field' }, fieldChildren)
	]);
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

function platformById(id) {
	for (var i = 0; i < PLATFORM_GROUPS.length; i++) {
		if (PLATFORM_GROUPS[i].id === id)
			return PLATFORM_GROUPS[i];
	}
	return null;
}

return view.extend({
	data: null,
	status: null,
	applying: false,
	applyBtn: null,
	cardsNode: null,
	platformInputs: null,
	modeSelect: null,
	portRow: null,
	clientsRow: null,
	aaaaRow: null,
	clientField: null,
	selectedPlatform: 'xbox_main',
	speedDetailNode: null,
	speedSlotInputs: null,
	speedResultsNode: null,
	speedButtons: [],
	testStates: null,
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
		cfg.clients_text = listToText(uci.get('chord_xbox', 'main', 'clients'));
		cfg.custom_hosts_text = listToText(uci.get('chord_xbox', 'main', 'custom_hosts'));

		PLATFORM_GROUPS.forEach(function(group) {
			var hasIp = false;
			group.slots.forEach(function(slot) {
				cfg[slot.key] = trim(uci.get('chord_xbox', 'main', slot.key));
				if (isIpv4(cfg[slot.key]))
					hasIp = true;
			});
			cfg[group.enableKey] = toBool(uci.get('chord_xbox', 'main', group.enableKey), false) || hasIp;
		});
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
		this.testStates = {};
		this.cardTesting = {};
		this.cardBenchCache = {};
		this.selectedPlatform = PLATFORM_GROUPS[0].id;
		this.activeTab = 'status';
		this.ensureTestStates();

		var self = this;
		var tabs = chordUi.tabs([
			{
				key: 'status',
				label: _('Status & Mode'),
				content: function() { return self.buildStatusModePane(); }
			},
			{
				key: 'speed',
				label: _('CDN Speed Test & IPs'),
				content: function() { return self.buildSpeedPane(); }
			},
			{
				key: 'logs',
				label: _('CDN Hit Logs'),
				content: function() { return self.buildLogsPane(); }
			}
		], 'status', function(key) {
			self.activeTab = key;
			if (key === 'logs')
				self.loadLogs(true, self.logsLoaded);
			else if (key === 'status')
				self.refreshStatus(false);
			else if (key === 'speed')
				self.populateSpeedDetail();
		});

		poll.add(function() {
			if (self.activeTab === 'logs' && !self.logsLoading)
				return self.loadLogs(true, true);
			return Promise.resolve();
		}, 5);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Game CDN Accelerator')),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Accelerate Xbox, Microsoft Store, PlayStation, Nintendo Switch, EA and Battle.net game CDN downloads by steering catalog hostnames to low-latency IP addresses.'),
				' ',
				_('Inspired by XboxDownload (skydevil88/XboxDownload).')
			]),
			E('div', { 'class': 'cbi-section' }, [tabs])
		]);
	},

	ensureTestStates: function() {
		var self = this;
		this.testStates = {};
		PLATFORM_GROUPS.forEach(function(group) {
			var candidates = self.collectConfiguredIps(group);
			self.testStates[group.id] = {
				candidatesText: candidates.join('\n'),
				candidatesDirty: false,
				notes: {},
				results: null,
				testing: false,
				progressDone: 0,
				progressTotal: 0,
				autoLoading: false,
				autoLoaded: false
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

	parseCandidateText: function(text, notes) {
		var seen = {};
		var out = [];
		String(text || '').split(/\r?\n/).forEach(function(line) {
			var raw = trim(line);
			if (!raw || raw.charAt(0) === '#')
				return;
			var parts = raw.split(/\s+/);
			var ip = parts[0];
			if (!isIpv4(ip) || seen[ip])
				return;
			seen[ip] = true;
			if (parts.length > 1 && notes && !notes[ip])
				notes[ip] = parts.slice(1).join(' ');
			out.push(ip);
		});
		return out;
	},

	platformStatusEntry: function(id) {
		var list = this.status && Array.isArray(this.status.platforms) ? this.status.platforms : [];
		for (var i = 0; i < list.length; i++) {
			if (list[i] && list[i].id === id)
				return list[i];
		}
		return null;
	},

	isPlatformEnabled: function(group) {
		return !!this.data[group.enableKey] || this.collectConfiguredIps(group).length > 0;
	},

	buildStatusModePane: function() {
		var self = this;

		this.cardsNode = E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;'
		});
		this.renderPlatformCards();

		var masterCheck = buildCheckbox(this.data.enabled, function(v) {
			self.data.enabled = v;
		}, _('Enable Game CDN Accelerator'));

		this.modeSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:' + chordUi.WIDTH.MEDIUM + ';box-sizing:border-box;'
		}, [
			E('option', { 'value': 'global' }, _('Global Integrated')),
			E('option', { 'value': 'client' }, _('Client-Scoped'))
		]);
		this.modeSelect.value = this.data.mode;
		this.modeSelect.addEventListener('change', function() {
			self.data.mode = self.modeSelect.value === 'client' ? 'client' : 'global';
			self.updateModeFields();
		});

		var portInput = buildTextInput(this.data.dns_port, function(v) {
			self.data.dns_port = trim(v);
		}, 'width:100%;max-width:' + chordUi.WIDTH.PORT + ';box-sizing:border-box;', '15353');

		var clientsTa = buildTextarea(this.data.clients_text, function(v) {
			self.data.clients_text = v;
		}, chordUi.WIDTH.MEDIUM, 4);

		var filterCheck = buildCheckbox(this.data.filter_aaaa, function(v) {
			self.data.filter_aaaa = v;
		}, _('Filter AAAA (IPv6) DNS answers in client mode'));

		this.portRow = fieldRow(_('Dedicated dnsmasq Port'), portInput,
			_('Local port used by the dedicated dnsmasq instance in client mode (default 15353).'));
		this.clientsRow = fieldRow(_('Client IP / MAC List'), clientsTa,
			_('One IPv4 address or MAC address per line. Used only in Client-Scoped mode.'));
		this.aaaaRow = fieldRow(_('IPv6 Filter (Filter AAAA)'), filterCheck,
			_('Drop AAAA answers in the dedicated dnsmasq instance to prefer IPv4 CDN paths. Used only in Client-Scoped mode.'));

		var cnCheck = buildCheckbox(this.data.cn_cname_redirect, function(v) {
			self.data.cn_cname_redirect = v;
		}, _('Redirect Xbox .com CDN hostnames to matching .cn CNAMEs'));

		var customTa = buildTextarea(this.data.custom_hosts_text, function(v) {
			self.data.custom_hosts_text = v;
		}, chordUi.WIDTH.LONG, 4);

		this.applyBtn = null;
		this.autoSelectBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'style': 'padding:9px 22px;font-size:14px;font-weight:600;white-space:nowrap;',
			'click': function() { return self.handleAutoSelectAll(); }
		}, _('Auto-Select Fastest for Enabled'));

		var advancedCard = E('div', {
			'style': 'margin-top:16px;padding:14px 16px;border:1px solid rgba(128,128,128,0.3);border-radius:8px;'
		}, [
			E('h4', { 'style': 'margin:0 0 4px;' }, _('Advanced Host Overrides')),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-bottom:10px;' },
				_('Optional fine-tuning for special networks. Most users can leave these options unchanged.')),
			E('div', { 'style': 'margin-bottom:10px;' }, [
				fieldRow(_('CN CNAME Redirect'), cnCheck,
					_('What it does: Xbox download hostnames have matching China .cn mirrors. When enabled, requests to .com hostnames are pointed to the equivalent .cn CNAME so DNS resolves to the closest domestic CDN edge automatically. How to use: keep this enabled unless you specifically need the original .com endpoints.'))
			]),
			fieldRow(_('Custom Host Mappings (domain=IPv4)'), customTa,
				E('div', {}, [
					E('p', { 'style': 'margin:0 0 4px;' },
						_('What it does: forces specific domains to a fixed IPv4 address, overriding both the built-in catalog and the platform IPs chosen above.')),
					E('p', { 'style': 'margin:0;' },
						_('How to use: enter one mapping per line in domain=IPv4 format, for example assets1.xboxlive.com=23.40.197.149.'))
				]))
		]);

		var modeCard = E('div', { 'class': 'cbi-section', 'style': 'margin-top:18px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Mode & Device Scope')),
			fieldRow(_('Master Enable'), masterCheck,
				_('Turn the Game CDN Accelerator addon on or off.')),
			fieldRow(_('Mode'), this.modeSelect, E('div', {}, [
				E('p', { 'style': 'margin:4px 0;' },
					_('Global Integrated mode writes Chord host overrides and direct rules for all devices without an extra daemon.')),
				E('p', { 'style': 'margin:4px 0;' },
					_('Client-Scoped mode starts a dedicated dnsmasq instance and redirects only the listed clients to it.'))
			])),
			this.clientsRow,
			this.portRow,
			this.aaaaRow,
			advancedCard
		]);
		this.updateModeFields();

		var autoActionBar = E('div', {
			'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;margin-bottom:14px;border:1px solid rgba(46,160,67,0.38);background:rgba(46,160,67,0.08);border-radius:10px;'
		}, [
			E('div', { 'style': 'min-width:220px;flex:1 1 320px;' }, [
				E('div', { 'style': 'font-weight:600;font-size:105%;margin-bottom:2px;' },
					_('One-Click CDN Auto-Selection')),
				E('div', { 'class': 'cbi-value-description', 'style': 'margin:0;' },
					_('Toggle platforms below, then click the button to benchmark and fill the fastest primary/backup IPs. Click "Save & Apply" at the bottom when ready to activate.'))
			]),
			this.autoSelectBtn
		]);

		return E('div', {}, [
			E('div', { 'class': 'cbi-section' }, [
				E('h3', { 'style': 'margin-top:0;margin-bottom:10px;' }, _('Platform Rule Status')),
				autoActionBar,
				this.cardsNode
			]),
			modeCard
		]);
	},

	updateModeFields: function() {
		var clientMode = !!this.data && this.data.mode === 'client';
		var display = clientMode ? '' : 'none';
		if (this.portRow)
			this.portRow.style.display = display;
		if (this.clientsRow)
			this.clientsRow.style.display = display;
		if (this.aaaaRow)
			this.aaaaRow.style.display = display;
	},

	renderPlatformCards: function() {
		if (!this.cardsNode)
			return;
		var self = this;
		dom.content(this.cardsNode, PLATFORM_GROUPS.map(function(group) {
			var enabled = self.isPlatformEnabled(group);
			var entry = self.platformStatusEntry(group.id);
			var ip = trim(self.data[group.slots[0].key]);
			var backup = trim(self.data[group.slots[1].key]);
			var ipText = !enabled ? '-' : (isIpv4(ip) ? ip : _('Not selected'));
			var backupText = !enabled ? '-' : (isIpv4(backup) ? backup : '-');
			var localBench = self.cardBenchCache && self.cardBenchCache[group.id];
			var speedKbps = 0;
			var latMs = 0;
			if (localBench && localBench.ip === ip) {
				speedKbps = Number(localBench.speed_kbps || 0);
				latMs = Number(localBench.latency_ms || 0);
			} else if (entry && entry.ip === ip) {
				speedKbps = Number(entry.speed_kbps || 0);
				latMs = Number(entry.latency_ms || 0);
			}
			var isTesting = !!(self.cardTesting && self.cardTesting[group.id]);
			var anyTesting = self.isAnyCardTesting() || !!self._autoSelecting || !!self.applying;

			var mainSpeedText = '';
			var speedColor = '#2e7d32';
			if (!enabled) {
				mainSpeedText = '';
			} else if (isTesting) {
				mainSpeedText = '...';
				speedColor = '#2e7d32';
			} else if (isIpv4(ip)) {
				var mbsStr = formatSpeedMBs(speedKbps);
				if (mbsStr) {
					mainSpeedText = mbsStr;
				} else if (isFinite(latMs) && latMs > 0) {
					mainSpeedText = String(Math.round(latMs)) + ' ' + _('ms');
				} else {
					mainSpeedText = '-- ' + _('MB/s');
					speedColor = 'rgba(46,125,50,0.65)';
				}
			} else {
				mainSpeedText = '-- ' + _('MB/s');
				speedColor = 'rgba(46,125,50,0.65)';
			}

			var tooltipParts = [];
			if (enabled) {
				if (isFinite(latMs) && latMs > 0)
					tooltipParts.push(String(Math.round(latMs)) + ' ' + _('ms'));
				tooltipParts.push(_('Click to benchmark this platform'));
			}

			var speedTile = enabled ? E('button', {
				'type': 'button',
				'disabled': anyTesting ? 'disabled' : null,
				'title': tooltipParts.join(' · '),
				'style': 'background:none;border:none;padding:2px 4px;margin:0;flex-shrink:0;text-align:right;' +
					'font-family:inherit;font-variant-numeric:tabular-nums;font-weight:700;font-size:122%;letter-spacing:-0.02em;line-height:1.2;white-space:nowrap;' +
					'color:' + speedColor + ';' +
					(anyTesting ? 'cursor:default;opacity:0.55;' : 'cursor:pointer;'),
				'click': function() { return self.testCardSpeed(group); }
			}, mainSpeedText) : E('span', {});

			var toggle = buildCheckbox(enabled, function(checked) {
				self.setPlatformEnabled(group, checked);
			}, _('Enabled'));

			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.32);border-radius:8px;padding:14px 16px;min-width:0;'
			}, [
				E('div', {
					'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;'
				}, [
					E('strong', { 'style': 'font-size:104%;' }, group.title),
					chordUi.badge(enabled ? _('Active') : _('Disabled'), enabled ? 'ok' : 'neutral')
				]),
				E('div', {
					'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0;'
				}, [
					E('div', { 'style': 'min-width:0;flex:1;' }, [
						E('div', { 'style': 'margin:4px 0;' }, [
							E('span', { 'class': 'chord-muted' }, _('Primary IP') + ': '),
							E('span', { 'style': 'font-family:monospace;word-break:break-all;' }, ipText)
						]),
						E('div', { 'style': 'margin:4px 0;' }, [
							E('span', { 'class': 'chord-muted' }, _('Backup IP') + ': '),
							E('span', { 'style': 'font-family:monospace;word-break:break-all;' }, backupText)
						])
					]),
					speedTile
				]),
				E('div', {
					'style': 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;'
				}, [
					toggle,
					E('span', { 'class': 'chord-muted' },
						enabled ? (isIpv4(ip) ? _('Ready') : _('Not selected')) : _('Disabled'))
				])
			]);
		}));
	},

	isAnyCardTesting: function() {
		var map = this.cardTesting || {};
		return Object.keys(map).some(function(k) { return !!map[k]; });
	},

	testCardSpeed: function(group) {
		var self = this;
		if (!group || !this.isPlatformEnabled(group))
			return Promise.resolve();
		if (this.applying || this._autoSelecting || this.isAnyCardTesting())
			return Promise.resolve();
		this.cardTesting = this.cardTesting || {};

		var ip = trim(this.data[group.slots[0].key]);
		this.cardTesting[group.id] = true;
		this.setSpeedBusy(true);
		this.renderPlatformCards();

		if (isIpv4(ip)) {
			var host = group.slots[0] ? group.slots[0].host : 'assets2.xboxlive.cn';
			return callTestCdn([ip], host, group.id).then(function(raw) {
				var res = unwrapResult(raw) || {};
				var items = Array.isArray(res.items) ? res.items : [];
				var item = items[0] || null;
				if (!item || !item.ok) {
					notify('warning', group.title + ': ' + ip + ' ' + _('unreachable or timed out'));
				} else {
					var spd = Number(item.speed_kbps || 0);
					var lat = Number(item.latency_ms || 0);
					self.cardBenchCache[group.id] = { ip: ip, speed_kbps: spd, latency_ms: lat };
					var desc = formatSpeedMBs(spd) || (lat > 0 ? String(Math.round(lat)) + ' ' + _('ms') : _('OK'));
					notify('info', group.title + ' (' + ip + '): ' + desc);
				}
			}).catch(function(err) {
				notify('error', _('Speed test failed: ') + errText(err));
			}).then(function() {
				self.cardTesting[group.id] = false;
				self.setSpeedBusy(false);
				self.renderPlatformCards();
			});
		}

		return callAutoSelect(group.id, true).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Auto-select failed'));
			var results = Array.isArray(res.results) ? res.results : [];
			var r = results[0];
			if (!r || !r.selected || !r.primary) {
				notify('warning', group.title + ': ' + _('No reachable target IP was found.'));
				return;
			}
			self.data[group.slots[0].key] = r.primary;
			self.data[group.slots[1].key] = r.backup || '';
			self.cardBenchCache[group.id] = {
				ip: r.primary,
				speed_kbps: Number(r.speed_kbps || 0),
				latency_ms: Number(r.latency_ms || 0)
			};
			self.syncAllInputs();
			self.updateSpeedDetails();
			notify('info', group.title + ' -> ' + r.primary + '. ' + _('Click "Save & Apply" to activate.'));
		}).catch(function(err) {
			notify('error', _('Auto-select failed') + ': ' + errText(err));
		}).then(function() {
			self.cardTesting[group.id] = false;
			self.setSpeedBusy(false);
			self.renderPlatformCards();
		});
	},

	setPlatformEnabled: function(group, enabled) {
		this.data[group.enableKey] = !!enabled;
		if (!enabled) {
			group.slots.forEach(function(slot) {
				this.data[slot.key] = '';
			}, this);
			var ts = this.testStates && this.testStates[group.id];
			if (ts) {
				ts.candidatesText = '';
				ts.candidatesDirty = false;
				ts.results = null;
			}
		}
		this.renderPlatformCards();
		this.syncSpeedInputs();
		this.updateSpeedDetails();
	},

	buildSpeedPane: function() {
		var self = this;
		var groupSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:' + chordUi.WIDTH.MEDIUM + ';box-sizing:border-box;'
		});
		PLATFORM_GROUPS.forEach(function(group) {
			var o = E('option', { 'value': group.id }, group.title);
			if (group.id === self.selectedPlatform)
				o.selected = true;
			groupSel.appendChild(o);
		});
		groupSel.addEventListener('change', function() {
			self.selectedPlatform = groupSel.value;
			self.populateSpeedDetail();
		});

		this.speedDetailNode = E('div', { 'style': 'margin-top:12px;' });

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('CDN Speed Test & IPs')),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-bottom:8px;' },
				_('Measure latency and download speed for public CDN candidate IPs, then assign the fastest address as primary or backup.')),
			fieldRow(_('Platform'), groupSel,
				_('Select the game CDN platform to test or configure.')),
			this.speedDetailNode
		]);
	},

	populateSpeedDetail: function() {
		if (!this.speedDetailNode)
			return;
		var self = this;
		var group = platformById(this.selectedPlatform) || PLATFORM_GROUPS[0];
		this.selectedPlatform = group.id;
		var ts = this.testStates[group.id];
		this.speedButtons = [];
		this.speedSlotInputs = {};

		var primaryInput = buildTextInput(this.data[group.slots[0].key], function(v) {
			self.data[group.slots[0].key] = trim(v);
			self.syncCandidatesFromConfig(group.id);
			self.renderPlatformCards();
		}, 'width:100%;max-width:' + chordUi.WIDTH.MEDIUM + ';box-sizing:border-box;', '0.0.0.0');
		this.speedSlotInputs[group.slots[0].key] = primaryInput;
		this.platformInputs[group.slots[0].key] = primaryInput;

		var backupInput = buildTextInput(this.data[group.slots[1].key], function(v) {
			self.data[group.slots[1].key] = trim(v);
			self.syncCandidatesFromConfig(group.id);
			self.renderPlatformCards();
		}, 'width:100%;max-width:' + chordUi.WIDTH.MEDIUM + ';box-sizing:border-box;', '0.0.0.0');
		this.speedSlotInputs[group.slots[1].key] = backupInput;
		this.platformInputs[group.slots[1].key] = backupInput;

		var emptyHint = _('Leave empty when enabled to auto-select fastest CDN');

		var candidatesTa = buildTextarea(ts.candidatesText, function(v) {
			ts.candidatesText = v;
			ts.candidatesDirty = true;
		}, chordUi.WIDTH.MEDIUM, 6);
		ts.candidatesEl = candidatesTa;

		var loadDefaultBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleImportCandidates('builtin'); }
		}, _('Load Default Candidates'));
		var importOnlineBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleImportCandidates('online'); }
		}, _('Import Online Candidates'));

		var testBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.runSpeedTest(group); }
		}, _('Run Speed Test'));

		this.speedButtons = [loadDefaultBtn, importOnlineBtn, testBtn];
		this.speedResultsNode = E('div', { 'style': 'margin-top:12px;overflow-x:auto;' });

		dom.content(this.speedDetailNode, [
			fieldRow(_('Primary IP'), primaryInput, emptyHint),
			fieldRow(_('Backup IP'), backupInput, emptyHint),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Candidate IP List')),
				E('div', { 'class': 'cbi-value-field' }, [
					candidatesTa,
					E('div', { 'class': 'cbi-value-description' },
						_('One candidate IPv4 address per line. Import built-in defaults or fetch the online list.')),
					E('div', {
						'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;'
					}, [loadDefaultBtn, importOnlineBtn])
				])
			]),
			E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:14px 0;'
			}, [testBtn]),
			this.speedResultsNode
		]);

		this.renderSpeedResults(group);
		this.autoLoadBuiltinCandidates(group, ts);
	},

	autoLoadBuiltinCandidates: function(group, ts) {
		var self = this;
		if (!ts || ts.candidatesDirty || ts.autoLoading || ts.autoLoaded)
			return Promise.resolve();
		if (trim(ts.candidatesText) !== '')
			return Promise.resolve();
		ts.autoLoading = true;
		return callImportCandidates(group.id, 'builtin').then(function(raw) {
			ts.autoLoading = false;
			ts.autoLoaded = true;
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				return;
			if (ts.candidatesDirty || trim(ts.candidatesText) !== '')
				return;
			var items = Array.isArray(res.items) ? res.items : [];
			var ips = [];
			ts.notes = ts.notes || {};
			items.forEach(function(item) {
				if (!item || !isIpv4(item.ip) || ips.indexOf(item.ip) >= 0)
					return;
				ips.push(item.ip);
				if (item.note)
					ts.notes[item.ip] = String(item.note);
			});
			if (!ips.length)
				return;
			ts.candidatesText = ips.join('\n');
			if (ts.candidatesEl)
				ts.candidatesEl.value = ts.candidatesText;
			if (self.selectedPlatform === group.id)
				self.renderSpeedResults(group);
		}).catch(function() {
			ts.autoLoading = false;
		});
	},

	syncSpeedInputs: function() {
		if (!this.speedSlotInputs)
			return;
		var group = platformById(this.selectedPlatform);
		if (!group)
			return;
		group.slots.forEach(function(slot) {
			var input = this.speedSlotInputs && this.speedSlotInputs[slot.key];
			if (input)
				input.value = this.data[slot.key] == null ? '' : String(this.data[slot.key]);
			if (this.platformInputs && this.platformInputs[slot.key])
				this.platformInputs[slot.key] = input || this.platformInputs[slot.key];
		}, this);
	},

	updateSpeedDetails: function() {
		var group = platformById(this.selectedPlatform);
		if (!group || !this.testStates)
			return;
		var ts = this.testStates[group.id];
		if (ts && ts.candidatesEl && ts.candidatesEl.value !== ts.candidatesText)
			ts.candidatesEl.value = ts.candidatesText;
		this.syncSpeedInputs();
		this.renderSpeedResults(group);
	},

	handleImportCandidates: function(source, silent) {
		var self = this;
		var group = platformById(this.selectedPlatform);
		if (!group)
			return Promise.resolve();
		var ts = this.testStates[group.id];
		this.setSpeedBusy(true);
		return callImportCandidates(group.id, source).then(function(raw) {
			var res = unwrapResult(raw) || {};
			self.setSpeedBusy(false);
			if (res.ok === false)
				throw new Error(res.error || _('Failed to import candidates'));
			var items = Array.isArray(res.items) ? res.items : [];
			if (!items.length) {
				if (!silent)
					notify('warning', _('No candidates were imported for this platform.'));
				return;
			}
			ts.notes = {};
			var ips = [];
			items.forEach(function(item) {
				if (!item || !isIpv4(item.ip))
					return;
				if (ips.indexOf(item.ip) < 0)
					ips.push(item.ip);
				if (item.note)
					ts.notes[item.ip] = String(item.note);
			});
			ts.candidatesText = ips.join('\n');
			ts.candidatesDirty = true;
			ts.autoLoaded = true;
			ts.results = null;
			ts.progressDone = 0;
			ts.progressTotal = 0;
			if (ts.candidatesEl)
				ts.candidatesEl.value = ts.candidatesText;
			self.renderSpeedResults(group);
			if (!silent)
				notify('info', res.source === 'builtin' ? _('Loaded built-in candidates.') : _('Imported online candidates.'));
		}).catch(function(err) {
			self.setSpeedBusy(false);
			if (!silent)
				notify('error', _('Failed to import candidates: ') + errText(err));
		});
	},

	setSpeedBusy: function(busy) {
		(this.speedButtons || []).forEach(function(btn) {
			if (btn)
				btn.disabled = !!busy;
		});
		if (this.autoSelectBtn)
			this.autoSelectBtn.disabled = !!busy;
	},

	runSpeedTest: function(group) {
		var self = this;
		var ts = this.testStates && this.testStates[group.id];
		if (!ts || ts.testing)
			return Promise.resolve();

		var candidates = this.parseCandidateText(ts.candidatesText, ts.notes);
		if (!candidates.length) {
			notify('error', _('Enter at least one valid IPv4 address to test.'));
			return Promise.resolve();
		}
		var host = group.slots[0].host;
		if (!/^[A-Za-z0-9._-]+$/.test(host)) {
			notify('error', _('Enter a valid test hostname.'));
			return Promise.resolve();
		}

		ts.testing = true;
		ts.results = [];
		ts.progressTotal = candidates.length;
		ts.progressDone = 0;
		ts.notes = ts.notes || {};
		this.setSpeedBusy(true);
		this.renderSpeedResults(group);

		var index = 0;
		function runNext() {
			if (index >= candidates.length)
				return Promise.resolve();
			var batch = candidates.slice(index, index + SPEED_BATCH_SIZE);
			index += batch.length;
			ts.progressDone = Math.min(index, ts.progressTotal);
			self.renderSpeedResults(group);
			return callTestCdn(batch, host, group.id).then(function(res) {
				var items = normalizeArray(res);
				items.forEach(function(item) {
					if (!item)
						return;
					if (!item.note && ts.notes && ts.notes[item.ip])
						item.note = ts.notes[item.ip];
					ts.results.push(item);
				});
				self.renderSpeedResults(group);
				return runNext();
			});
		}

		return runNext().then(function() {
			ts.testing = false;
			self.setSpeedBusy(false);
			self.renderSpeedResults(group);
		}).catch(function(err) {
			ts.testing = false;
			self.setSpeedBusy(false);
			self.renderSpeedResults(group);
			notify('error', _('CDN speed test failed: ') + errText(err));
		});
	},

	renderSpeedResults: function(group) {
		if (!this.speedResultsNode)
			return;
		if (group.id !== this.selectedPlatform)
			return;
		var self = this;
		var ts = this.testStates && this.testStates[group.id];
		if (!ts)
			return;

		var rows = [];
		if (ts.testing) {
			var done = Number(ts.progressDone || 0);
			var total = Number(ts.progressTotal || 0);
			rows.push(E('tr', {}, E('td', {
				'colspan': '7',
				'style': 'text-align:center;font-weight:600;padding:12px;'
			}, _('Testing') + ' ' + done + ' / ' + total + '...')));
		}

		var results = Array.isArray(ts.results) ? ts.results.slice() : [];
		if (results.length) {
			var sorted = results.sort(function(a, b) {
				if (!!a.ok !== !!b.ok)
					return a.ok ? -1 : 1;
				return Number(a.latency_ms || 0) - Number(b.latency_ms || 0);
			});
			sorted.forEach(function(r) {
				var ok = !!r.ok;
				var lat = Number(r.latency_ms);
				var speed = Number(r.speed_kbps);
				var note = r.note || (ts.notes && ts.notes[r.ip]) || '';
				var setPrimaryBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding:2px 8px;',
					'click': function() { self.assignSpeedIp(group, 0, r.ip); }
				}, _('Set Primary'));
				var setBackupBtn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:2px 8px;',
					'click': function() { self.assignSpeedIp(group, 1, r.ip); }
				}, _('Set Backup'));
				rows.push(E('tr', {}, [
					E('td', { 'style': 'font-family:monospace;white-space:nowrap;' }, String(r.ip || '-')),
					E('td', {}, note || '-'),
					E('td', {}, chordUi.badge(ok ? _('OK') : _('Failed'), ok ? 'ok' : 'error')),
					E('td', {}, ok && isFinite(lat) ? String(Math.round(lat)) + ' ' + _('ms') : '-'),
					E('td', {}, ok ? formatSpeed(speed) : '-'),
					E('td', {}, setPrimaryBtn),
					E('td', {}, setBackupBtn)
				]));
			});
		} else if (!ts.testing) {
			var emptyText = Array.isArray(ts.results) ? _('No valid target IP was tested.') : _('No test results yet.');
			rows.push(E('tr', {}, E('td', {
				'colspan': '7',
				'style': 'text-align:center;opacity:0.7;padding:14px;'
			}, emptyText)));
		}

		var table = E('table', { 'class': 'table cbi-section-table cbi-section-table-titles' }, [
			E('thead', {}, E('tr', { 'class': 'cbi-section-table-titles' }, [
				E('th', { 'class': 'cbi-section-table-cell' }, _('IP')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Note')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Status')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Latency (ms)')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Speed')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Set Primary')),
				E('th', { 'class': 'cbi-section-table-cell' }, _('Set Backup'))
			])),
			E('tbody', {}, rows)
		]);
		dom.content(this.speedResultsNode, table);
	},

	assignSpeedIp: function(group, slotIndex, ip) {
		var slot = group.slots[slotIndex];
		this.data[slot.key] = ip;
		if (this.speedSlotInputs && this.speedSlotInputs[slot.key])
			this.speedSlotInputs[slot.key].value = ip;
		if (this.platformInputs && this.platformInputs[slot.key])
			this.platformInputs[slot.key].value = ip;
		this.syncCandidatesFromConfig(group.id);
		this.renderPlatformCards();
		notify('info', _('Assigned IP to ') + group.title + ' (' + slot.label + '). ' + _('Save & Apply to activate.'));
	},

	syncCandidatesFromConfig: function(groupId) {
		if (!this.testStates || !this.data)
			return;
		var group = platformById(groupId);
		if (!group)
			return;
		var ts = this.testStates[groupId];
		if (!ts || ts.candidatesDirty)
			return;
		ts.candidatesText = this.collectConfiguredIps(group).join('\n');
		if (ts.candidatesEl)
			ts.candidatesEl.value = ts.candidatesText;
	},

	handleAutoSelectAll: function() {
		var self = this;
		if (this.applying || this._autoSelecting || this.isAnyCardTesting())
			return Promise.resolve();

		var enabledGroups = PLATFORM_GROUPS.filter(function(g) {
			return self.isPlatformEnabled(g);
		});
		if (!enabledGroups.length) {
			notify('warning', _('Please enable at least one platform first.'));
			return Promise.resolve();
		}

		this._autoSelecting = true;
		this.setSpeedBusy(true);
		this.renderPlatformCards();

		var selected = [];
		var chain = Promise.resolve();
		enabledGroups.forEach(function(group, idx) {
			chain = chain.then(function() {
				var prefix = '(' + (idx + 1) + '/' + enabledGroups.length + ') ' + group.title;
				notify('info', _('Auto-selecting fastest CDN') + ' ' + prefix + '...', { id: 'xbox-auto-select' });
				return callAutoSelect(group.id, true).then(function(raw) {
					var res = unwrapResult(raw) || {};
					if (res.ok === false)
						throw new Error(res.error || _('Auto-select failed'));
					var results = Array.isArray(res.results) ? res.results : [];
					results.forEach(function(r) {
						if (r && r.selected && r.primary) {
							self.data[group.slots[0].key] = r.primary;
							self.data[group.slots[1].key] = r.backup || '';
							self.cardBenchCache[group.id] = {
								ip: r.primary,
								speed_kbps: Number(r.speed_kbps || 0),
								latency_ms: Number(r.latency_ms || 0)
							};
							self.syncAllInputs();
							self.renderPlatformCards();
							self.updateSpeedDetails();
							selected.push(r);
						}
					});
				});
			});
		});

		return chain.then(function() {
			if (!selected.length) {
				notify('warning', _('No reachable CDN candidate IP was found for the enabled platforms.'), { id: 'xbox-auto-select' });
				return;
			}
			var parts = selected.map(function(r) {
				return (r.name || r.group || '') + ' -> ' + (r.primary || '-');
			});
			notify('info', _('Selected fastest IPs') + ': ' + parts.join('; ') + '. ' + _('Click "Save & Apply" to activate.'), { id: 'xbox-auto-select' });
		}).catch(function(err) {
			notify('error', _('Auto-select failed') + ': ' + errText(err), { id: 'xbox-auto-select' });
		}).then(function() {
			self._autoSelecting = false;
			self.setSpeedBusy(false);
			self.renderPlatformCards();
			if (self.applyBtn)
				self.applyBtn.disabled = false;
		});
	},

	reloadConfig: function() {
		var self = this;
		if (typeof uci.unload === 'function')
			uci.unload('chord_xbox');
		return uci.load('chord_xbox').then(function() {
			self.data = self.readConfig();
		});
	},

	syncAllInputs: function() {
		PLATFORM_GROUPS.forEach(function(group) {
			group.slots.forEach(function(slot) {
				var input = this.platformInputs && this.platformInputs[slot.key];
				if (input)
					input.value = this.data[slot.key] == null ? '' : String(this.data[slot.key]);
			}, this);
		}, this);
		this.syncSpeedInputs();
	},

	validateConfig: function() {
		var d = this.data;
		var port = trim(d.dns_port);
		if (!/^[0-9]+$/.test(port) || parseInt(port, 10) < 1 || parseInt(port, 10) > 65535)
			return Promise.reject(new Error(_('DNS port must be an integer between 1 and 65535.')));

		if (d.mode === 'client') {
			var clients = toList(d.clients_text);
			for (var i = 0; i < clients.length; i++) {
				if (!validClientEntry(clients[i]))
					return Promise.reject(new Error(_('Each client entry must be an IPv4 address or MAC address: ') + clients[i]));
			}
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
					return Promise.reject(new Error(_('Invalid IPv4 address: ') + group.title + ' ' + slot.label + ' (' + v + ')'));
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
				var hasIp = false;
				group.slots.forEach(function(slot) {
					var v = trim(d[slot.key]);
					if (isIpv4(v))
						hasIp = true;
				});
				var enabled = !!d[group.enableKey] || hasIp;
				d[group.enableKey] = enabled;
				uci.set('chord_xbox', 'main', group.enableKey, enabled ? '1' : '0');
				group.slots.forEach(function(slot) {
					uci.set('chord_xbox', 'main', slot.key, trim(d[slot.key]));
				});
			});

			uci.set('chord_xbox', 'main', 'clients', clients.length ? clients : '');
			uci.set('chord_xbox', 'main', 'custom_hosts', customHosts.length ? customHosts : '');
			return uci.save().then(function() {
				if (ui.changes && typeof ui.changes.apply === 'function')
					return Promise.resolve(ui.changes.apply(true));
				if (typeof uci.apply === 'function')
					return Promise.resolve(uci.apply());
				return Promise.resolve();
			});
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
		}).catch(function(err) {
			notify('error', _('Apply failed: ') + errText(err));
		}).then(function() {
			return self.reloadConfig().catch(function() {}).then(function() {
				return self.refreshStatus(false);
			});
		}).then(function() {
			self.syncAllInputs();
			self.renderPlatformCards();
			self.updateSpeedDetails();
			self.applying = false;
			if (self.applyBtn)
				self.applyBtn.disabled = false;
		});
	},

	handleApply: function() {
		return this.applyConfig(_('Configuration applied.'));
	},

	refreshStatus: function(showNotify) {
		var self = this;
		return callStatus().then(function(res) {
			self.status = unwrapResult(res) || {};
			self.renderPlatformCards();
			if (showNotify)
				notify('info', _('Status refreshed.'));
		}, function(err) {
			if (showNotify)
				notify('error', _('Failed to refresh status: ') + errText(err));
		});
	},

	buildLogsPane: function() {
		var self = this;
		var filterInput = buildTextInput(this.logsFilter, function(v) {
			self.logsFilter = trim(v);
			self.logsPage = 1;
			self.renderLogsTable();
		}, 'width:100%;max-width:' + chordUi.WIDTH.SHORT + ';box-sizing:border-box;', _('Filter by domain or client'));

		if (!this.logsFilter)
			filterInput.value = '';

		this.logsRefreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.loadLogs(true); }
		}, _('Refresh Logs'));

		this.logsCountNode = E('span', { 'class': 'chord-muted' }, '');
		this.logsTableNode = E('div', { 'style': 'margin-top:10px;overflow-x:auto;' });
		this.logsPagerNode = E('div', {}, '');

		this.renderLogsTable();

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('CDN Hit Logs')),
			E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;'
			}, [filterInput, this.logsRefreshBtn, this.logsCountNode]),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-top:6px;' },
				_('Recent DNS queries from the Chord DNS tap filtered to game CDN catalog domains.')),
			this.logsTableNode,
			this.logsPagerNode
		]);
	},

	loadLogs: function(force, silent) {
		var self = this;
		if (this.logsLoading)
			return Promise.resolve();
		if (!force && this.logsLoaded)
			return Promise.resolve();

		this.logsLoaded = true;
		this.logsLoading = true;
		this.logsError = '';
		if (!silent) {
			if (this.logsRefreshBtn)
				this.logsRefreshBtn.disabled = true;
			this.renderLogsTable();
		}

		return callLogs().then(function(res) {
			res = unwrapResult(res) || {};
			self.logs = Array.isArray(res.items) ? res.items : [];
			if (!silent)
				self.logsPage = 1;
			self.logsLoading = false;
			if (self.logsRefreshBtn)
				self.logsRefreshBtn.disabled = false;
			self.renderLogsTable();
		}, function(err) {
			if (!silent)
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
				var ansList = Array.isArray(item.answers) ? item.answers.map(function(a) { return String(a == null ? '' : a).trim(); }).filter(Boolean) : [];
				var ansFull = ansList.length ? ansList.join(', ') : String(item.answers == null ? '' : item.answers).trim();
				var ansNode;
				if (!ansFull) {
					ansNode = E('span', { 'class': 'chord-muted' }, '-');
				} else if (ansList.length > 1) {
					var primaryAns = ansList.find(function(a) { return isIpv4(a) || a.indexOf(':') >= 0; }) || ansList[ansList.length - 1];
					var summaryText = primaryAns + ' (+' + (ansList.length - 1) + ')';
					var expanded = false;
					ansNode = E('span', {
						'title': ansFull,
						'style': 'cursor:pointer;border-bottom:1px dotted rgba(128,128,128,0.55);',
						'click': function(ev) {
							expanded = !expanded;
							ev.currentTarget.textContent = expanded ? ansFull : summaryText;
							ev.currentTarget.style.whiteSpace = expanded ? 'normal' : 'nowrap';
							ev.currentTarget.style.wordBreak = expanded ? 'break-all' : 'normal';
						}
					}, summaryText);
				} else {
					ansNode = E('span', { 'title': ansFull }, ansFull);
				}
				var latency = Number(item.latency_us);
				var latText = isFinite(latency) && latency >= 0 ? (latency / 1000).toFixed(1) + ' ' + _('ms') : '-';
				var clientText = item.client_name ? (String(item.client_name) + ' (' + String(item.client_ip || '') + ')') : String(item.client_ip || '-');
				return E('tr', {}, [
					E('td', { 'style': 'white-space:nowrap;' }, formatTime(item.ts)),
					E('td', { 'style': 'max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': clientText }, clientText),
					E('td', { 'style': 'font-family:monospace;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', 'title': String(item.domain || '-') }, String(item.domain || '-')),
					E('td', { 'style': 'white-space:nowrap;' }, String(item.qtype || '-')),
					E('td', { 'style': 'white-space:nowrap;' }, statusLabel ? chordUi.badge(statusLabel, variant) : '-'),
					E('td', { 'style': 'font-family:monospace;font-size:85%;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, ansNode),
					E('td', { 'style': 'white-space:nowrap;' }, latText)
				]);
			});
		}

		var table = E('table', { 'class': 'table cbi-section-table' }, [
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
	},

	handleSaveApply: function() {
		return this.handleApply();
	},
	handleSave: null,
	handleReset: null
});
