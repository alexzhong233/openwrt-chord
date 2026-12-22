'use strict';

'require view';
'require ui';
'require rpc';
'require uci';
'require poll';
'require chord.ui as chordUI';

var callUpdateAdblock = rpc.declare({
	object: 'luci.chord',
	method: 'update_adblock',
	timeout: 180
});

var callDnsLogs = rpc.declare({
	object: 'luci.chord',
	method: 'dns_logs',
	params: ['limit', 'q', 'client', 'status'],
});

var callDnsStats = rpc.declare({
	object: 'luci.chord',
	method: 'dns_stats',
});

var callQuickOverride = rpc.declare({
	object: 'luci.chord',
	method: 'quick_override',
	params: ['action', 'domain', 'target_group'],
});

var PRESET_CATALOG = [
	{
		id: 'anti_ad',
		title: _('Basic Anti-Ad Preset'),
		desc: _('Maps to the MetaCubeX category-ads-all rule-set, covering common ad and tracking domains.')
	},
	{
		id: 'category-ads',
		title: _('Standard Ad Categories'),
		desc: _('Uses the category-ads rule-set: smaller size, moderate coverage.')
	},
	{
		id: 'category-ads-all',
		title: _('Full Ad Categories'),
		desc: _('Uses the category-ads-all rule-set, covering all ad subcategories.')
	}
];

function trim(s) {
	return String(s == null ? '' : s).trim();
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

function toBool(v, def) {
	if (v == null || v === '')
		return !!def;
	if (typeof v === 'boolean')
		return v;
	var s = String(v).trim().toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on' || s === 'enabled';
}

function toList(v) {
	if (v == null || v === '')
		return [];
	if (Array.isArray(v))
		return v.map(trim).filter(function(x) { return x.length > 0; });
	var s = trim(v);
	if (s.charAt(0) === '[') {
		try {
			var parsed = JSON.parse(s);
			if (Array.isArray(parsed))
				return parsed.map(trim).filter(function(x) { return x.length > 0; });
		} catch (e) {}
	}
	return s.split(/[\s,]+/).map(trim).filter(function(x) { return x.length > 0; });
}

function readSettings() {
	var presets = toList(uci.get('chord', 'adblock', 'preset'));
	if (!presets.length)
		presets = ['anti_ad'];
	var action = trim(uci.get('chord', 'adblock', 'block_action')) || 'nxdomain';
	if (['nxdomain', 'refused', 'success'].indexOf(action) < 0)
		action = 'nxdomain';
	return {
		enabled: toBool(uci.get('chord', 'adblock', 'enabled'), true),
		block_action: action,
		auto_update: toBool(uci.get('chord', 'adblock', 'auto_update'), true),
		update_interval_hours: trim(uci.get('chord', 'adblock', 'update_interval_hours')) || '24',
		ring_capacity: trim(uci.get('chord', 'adblock', 'ring_capacity')) || '2000',
		presets: presets
	};
}

function fetchStats() {
	return callDnsStats().then(function(raw) {
		var res = unwrapResult(raw);
		if (res && res.ok === false)
			throw new Error(res.error || _('Stats API returned an error'));
		if (res && res.stats && typeof res.stats === 'object')
			res = res.stats;
		return { data: res || null, error: null };
	}).catch(function(e) {
		return { data: null, error: errText(e) };
	});
}

function fetchLogs(filters) {
	var limit = parseInt(filters.limit, 10);
	if (!limit || limit <= 0)
		limit = 200;
	return callDnsLogs(limit, trim(filters.q), trim(filters.client), trim(filters.status)).then(function(raw) {
		var res = unwrapResult(raw);
		if (res && res.ok === false)
			throw new Error(res.error || _('Log API returned an error'));
		var items = Array.isArray(res) ? res : (res && Array.isArray(res.items) ? res.items : []);
		return { items: items, error: null };
	}).catch(function(e) {
		return { items: [], error: errText(e) };
	});
}

function statusLabel(status) {
	var s = trim(status).toLowerCase();
	if (s === 'blocked')
		return _('Blocked');
	if (s === 'ok')
		return _('Normal');
	if (s === 'error')
		return _('Error');
	return status || '—';
}

function statusColor(status) {
	var s = trim(status).toLowerCase();
	if (s === 'blocked')
		return '#c62828';
	if (s === 'ok')
		return '#2e7d32';
	if (s === 'error')
		return '#b45309';
	return 'inherit';
}

function shortActionLabel(action) {
	if (action === 'proxy')
		return _('Use Proxy');
	if (action === 'block')
		return _('Block');
	if (action === 'allow')
		return _('Allow');
	return _('Direct');
}

function formatTime(ts) {
	var n = Number(ts);
	if (!isFinite(n) || n <= 0)
		return '—';
	if (n > 1e12)
		n = n / 1000;
	var d = new Date(n * 1000);
	if (isNaN(d.getTime()))
		return String(ts);
	function pad(x) { return x < 10 ? '0' + x : String(x); }
	return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function formatLatency(us) {
	var n = Number(us);
	if (!isFinite(n) || n < 0)
		return '—';
	if (n >= 1000)
		return (n / 1000).toFixed(2) + ' ms';
	return n + ' µs';
}

function statCard(label, value, hint) {
	var children = [
		E('div', { 'class': 'chord-stat-label' }, label),
		E('div', { 'class': 'chord-stat-value' }, String(value))
	];
	if (hint)
		children.push(E('div', { 'class': 'chord-stat-hint' }, hint));
	return E('div', { 'class': 'chord-stat' }, children);
}

return view.extend({
	load: function() {
		var self = this;
		return uci.load('chord').then(function() {
			var settings = readSettings();
			var filters = { q: '', client: '', status: '', limit: '200' };
			self._initialSettings = settings;
			self._initialFilters = filters;
			return Promise.all([fetchStats(), fetchLogs(filters)]).then(function(res) {
				return {
					settings: settings,
					filters: filters,
					statsResult: res[0],
					logsResult: res[1]
				};
			});
		});
	},

	initState: function(data) {
		data = data || {};
		this.settings = data.settings || readSettings();
		this.filters = data.filters || { q: '', client: '', status: '', limit: '200' };
		this.statsResult = data.statsResult || { data: null, error: null };
		this.logsResult = data.logsResult || { items: [], error: null };
		this.presetIds = this.buildPresetIds();
		this.customPresetInput = '';
		this.activeTab = this.activeTab || 'logs';
		this.logPage = 1;
		this.logPageSize = 25;
		this._paused = false;
		this._updating = false;
		this._quickBusy = false;
		this._pollBusy = false;
	},

	buildPresetIds: function() {
		var ids = PRESET_CATALOG.map(function(p) { return p.id; });
		(this.settings.presets || []).forEach(function(id) {
			if (ids.indexOf(id) < 0)
				ids.push(id);
		});
		return ids;
	},

	findCatalog: function(id) {
		for (var i = 0; i < PRESET_CATALOG.length; i++) {
			if (PRESET_CATALOG[i].id === id)
				return PRESET_CATALOG[i];
		}
		return null;
	},

	buildSelect: function(getter, setter, options) {
		var sel = E('select', { 'class': 'cbi-input-select' });
		var current = String(getter());
		options.forEach(function(opt) {
			var o = E('option', { 'value': opt[0] }, opt[1]);
			if (current === String(opt[0]))
				o.selected = true;
			sel.appendChild(o);
		});
		sel.addEventListener('change', function() {
			setter(sel.value);
		});
		return sel;
	},

	buildCheckbox: function(getter, setter, label) {
		var cb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		cb.checked = !!getter();
		cb.addEventListener('change', function() { setter(cb.checked); });
		return E('label', { 'style': 'display: inline-flex; align-items: center; gap: 6px;' }, [cb, ' ', label]);
	},

	fieldRow: function(title, desc, control) {
		var children = [control];
		if (desc)
			children.push(E('div', { 'class': 'cbi-value-description' }, desc));
		return E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, title),
			E('div', { 'class': 'cbi-value-field' }, children)
		]);
	},

	buildSettingsSection: function() {
		var self = this;
		var s = this.settings;

		var enabledCb = this.buildCheckbox(
			function() { return s.enabled; },
			function(v) { s.enabled = v; },
			_('Enable DNS-Level Adblock')
		);

		var blockActionSel = this.buildSelect(
			function() { return s.block_action; },
			function(v) { s.block_action = v; },
			[
				['nxdomain', _('NXDOMAIN (domain does not exist)')],
				['refused', _('REFUSED (query refused)')],
				['success', _('Empty response (zero address / success)')]
			]
		);

		var autoUpdateCb = this.buildCheckbox(
			function() { return s.auto_update; },
			function(v) { s.auto_update = v; },
			_('Auto-update .mrs presets on schedule')
		);

		var intervalInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'min': '1',
			'max': '8760',
			'style': 'width: 10em;',
			'value': s.update_interval_hours
		});
		intervalInput.addEventListener('input', function() { s.update_interval_hours = intervalInput.value; });
		intervalInput.addEventListener('change', function() { s.update_interval_hours = intervalInput.value; });

		var ringInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'min': '100',
			'max': '100000',
			'style': 'width: 10em;',
			'value': s.ring_capacity
		});
		ringInput.addEventListener('input', function() { s.ring_capacity = ringInput.value; });
		ringInput.addEventListener('change', function() { s.ring_capacity = ringInput.value; });

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Adblock Settings')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Ad blocking is performed entirely at the DNS layer by concord: enabled .mrs rule-sets are injected into fake-ip-filter and return rcode responses, with no data-plane forwarding overhead and no extra adblock core.')),
			this.fieldRow(_('Master Switch'), _('When off, .mrs presets are no longer injected into DNS rules.'), enabledCb),
			this.fieldRow(_('Block Action'), _('rcode returned by nameserver-policy when an ad rule matches.'), blockActionSel),
			this.fieldRow(_('Auto Update'), _('The backend checks and updates presets on schedule, writing to the persistent directory only on explicit trigger or when the interval is due.'), autoUpdateCb),
			this.fieldRow(_('Update Interval (hours)'), _('Allowed range: 1–8760 hours.'), intervalInput),
			this.fieldRow(_('In-Memory Log Ring Size (entries)'), _('DNS query logs are kept only in a tmpfs in-memory ring buffer and cleared on reboot; restart the service after changing this.'), ringInput)
		]);
	},

	togglePreset: function(id, enabled) {
		var presets = this.settings.presets;
		var idx = presets.indexOf(id);
		if (enabled) {
			if (idx < 0)
				presets.push(id);
		} else if (idx >= 0) {
			presets.splice(idx, 1);
		}
	},

	buildPresetCard: function(id) {
		var self = this;
		var catalog = this.findCatalog(id);
		var s = this.settings;

		var cb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		cb.checked = s.presets.indexOf(id) >= 0;
		cb.addEventListener('change', function() {
			self.togglePreset(id, cb.checked);
		});

		var children = [
			E('label', { 'style': 'display: flex; align-items: center; gap: 8px; cursor: pointer;' }, [
				cb,
				E('strong', {}, catalog ? catalog.title : _('Custom Preset')),
				E('code', { 'style': 'margin-left: auto; font-size: 85%;' }, id)
			]),
			E('div', { 'style': 'margin-top: 6px; font-size: 88%; opacity: 0.8;' },
				catalog ? catalog.desc : _('Custom .mrs preset stored in /etc/chord/geodata/.'))
		];

		if (!catalog) {
			children.push(E('div', { 'style': 'margin-top: 6px;' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-remove',
					'style': 'padding: 2px 8px; font-size: 85%;',
					'click': function() {
						self.settings.presets = self.settings.presets.filter(function(x) { return x !== id; });
						self.presetIds = self.presetIds.filter(function(x) { return x !== id; });
						self.rerenderPresets();
					}
				}, _('Remove'))
			]));
		}

		return E('div', {
			'style': 'padding: 10px 12px; border: 1px solid rgba(128,128,128,0.35); border-radius: 6px;'
		}, children);
	},

	buildPresetsSection: function() {
		var self = this;

		var cards = this.presetIds.map(function(id) {
			return self.buildPresetCard(id);
		});

		var grid = E('div', {
			'style': 'display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; margin-top: 8px;'
		}, cards);

		var customInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('Enter custom preset ID'),
			'value': this.customPresetInput || ''
		});
		customInput.addEventListener('input', function() {
			self.customPresetInput = customInput.value;
		});

		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				var id = trim(self.customPresetInput);
				if (!/^[A-Za-z0-9._-]+$/.test(id) || id.length > 128 || id.indexOf('..') >= 0) {
					ui.addNotification(null, E('p', {}, _('Preset IDs may contain only letters, digits, dots, underscores, and hyphens, with no consecutive dots.')), 'warning');
					return;
				}
				if (self.presetIds.indexOf(id) < 0)
					self.presetIds.push(id);
				if (self.settings.presets.indexOf(id) < 0)
					self.settings.presets.push(id);
				self.customPresetInput = '';
				self.rerenderPresets();
			}
		}, _('Add Preset'));

		var updateBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() { self.updateAdblock(updateBtn); }
		}, _('Update .mrs Presets'));

		this.presetsBox = E('div', {}, [
			grid,
			E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px;' }, [
				customInput,
				addBtn
			])
		]);

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 10px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('.mrs Ad Presets')),
				E('div', { 'style': 'margin-left: auto;' }, updateBtn)
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Presets are stored as .mrs rule-sets in /etc/chord/geodata/ and atomically replaced after downloading to a temp file. Clicking "Update .mrs Presets" saves the current selection first, then triggers the backend update.')),
			E('div', {}, this.presetsBox)
		]);
	},

	rerenderPresets: function() {
		if (!this.presetsBox)
			return;
		while (this.presetsBox.firstChild)
			this.presetsBox.removeChild(this.presetsBox.firstChild);
		var self = this;
		this.presetsBox.appendChild(E('div', {
			'style': 'display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; margin-top: 8px;'
		}, this.presetIds.map(function(id) { return self.buildPresetCard(id); })));

		var customInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('Enter custom preset ID'),
			'value': this.customPresetInput || ''
		});
		customInput.addEventListener('input', function() { self.customPresetInput = customInput.value; });
		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				var id = trim(self.customPresetInput);
				if (!/^[A-Za-z0-9._-]+$/.test(id) || id.length > 128 || id.indexOf('..') >= 0) {
					ui.addNotification(null, E('p', {}, _('Preset IDs may contain only letters, digits, dots, underscores, and hyphens, with no consecutive dots.')), 'warning');
					return;
				}
				if (self.presetIds.indexOf(id) < 0)
					self.presetIds.push(id);
				if (self.settings.presets.indexOf(id) < 0)
					self.settings.presets.push(id);
				self.customPresetInput = '';
				self.rerenderPresets();
			}
		}, _('Add Preset'));
		this.presetsBox.appendChild(E('div', {
			'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px;'
		}, [customInput, addBtn]));
	},

	buildStatsSection: function() {
		this.statsBox = E('div', {});
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Blocking Statistics')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Stats come from the chord-helper in-memory ring buffer and local read-only API, refreshed every 5 seconds.')),
			this.statsBox
		]);
	},

	renderStats: function() {
		if (!this.statsBox)
			return;
		while (this.statsBox.firstChild)
			this.statsBox.removeChild(this.statsBox.firstChild);

		var res = this.statsResult || {};
		if (res.error) {
			var self = this;
			this.statsBox.appendChild(E('div', {
				'style': 'padding: 8px 12px; border-left: 4px solid #d9534f;'
			}, [
				E('span', {}, _('Stats API unavailable: ') + res.error),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding: 2px 8px;',
					'click': function() { self.refreshStats(); }
				}, _('Retry'))
			]));
			return;
		}

		var stats = res.data;
		if (!stats) {
			this.statsBox.appendChild(E('div', { 'style': 'opacity: 0.7;' }, _('No statistics available.')));
			return;
		}

		var total = Number(stats.total) || 0;
		var blocked = Number(stats.blocked) || 0;
		var rate = Number(stats.block_rate);
		if (!isFinite(rate))
			rate = total > 0 ? blocked / total : 0;
		var topClients = Array.isArray(stats.top_clients) ? stats.top_clients : [];
		var topBlocked = Array.isArray(stats.top_blocked) ? stats.top_blocked : [];
		var topBlockedText = topBlocked.length
			? String(topBlocked[0].domain || '—') + ' (' + String(topBlocked[0].count || 0) + ')'
			: '—';

		this.statsBox.appendChild(E('div', { 'class': 'chord-stat-strip' }, [
			statCard(_('Total Queries'), total),
			statCard(_('Blocked'), blocked),
			statCard(_('Block Rate'), (rate * 100).toFixed(1) + '%'),
			statCard(_('Clients (Top 10)'), topClients.length),
			statCard(_('Top Blocked Domains'), topBlockedText)
		]));
	},

	buildLogsSection: function() {
		var self = this;
		var f = this.filters;

		var qInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Domain keyword'),
			'value': f.q || ''
		});
		qInput.style.width = '180px';
		qInput.style.maxWidth = '200px';
		qInput.style.boxSizing = 'border-box';
		qInput.addEventListener('input', function() { f.q = qInput.value; });
		qInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				self.applyFilters();
			}
		});

		var clientInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Client IP or name'),
			'value': f.client || ''
		});
		clientInput.style.width = '180px';
		clientInput.style.maxWidth = '200px';
		clientInput.style.boxSizing = 'border-box';
		clientInput.addEventListener('input', function() { f.client = clientInput.value; });
		clientInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				self.applyFilters();
			}
		});

		var statusSel = E('select', { 'class': 'cbi-input-select' });
		statusSel.style.width = '100%';
		statusSel.style.maxWidth = '160px';
		statusSel.style.boxSizing = 'border-box';
		[
			['', _('All statuses')],
			['blocked', _('Blocked')],
			['ok', _('Normal')],
			['error', _('Error')]
		].forEach(function(opt) {
			var o = E('option', { 'value': opt[0] }, opt[1]);
			if (String(f.status || '') === opt[0])
				o.selected = true;
			statusSel.appendChild(o);
		});
		statusSel.addEventListener('change', function() {
			f.status = statusSel.value;
			self.applyFilters();
		});

		var limitSel = E('select', { 'class': 'cbi-input-select' });
		limitSel.style.width = '100%';
		limitSel.style.maxWidth = '100px';
		limitSel.style.boxSizing = 'border-box';
		[['100', '100'], ['200', '200'], ['500', '500'], ['1000', '1000']].forEach(function(opt) {
			var o = E('option', { 'value': opt[0] }, opt[1]);
			if (String(f.limit || '200') === opt[0])
				o.selected = true;
			limitSel.appendChild(o);
		});
		limitSel.addEventListener('change', function() {
			f.limit = limitSel.value;
			self.applyFilters();
		});

		var filterBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { self.applyFilters(); }
		}, _('Filter'));

		this.pollToggleBtn = E('button', {
			'class': 'btn cbi-button',
			'click': function() { self.togglePoll(); }
		}, _('Pause Auto-Refresh'));

		this.logErrorBox = E('div', {});
		this.logBody = E('tbody', {});
		this.logPagerBox = E('div', {});

		var table = E('table', { 'class': 'table chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('Time')),
				E('th', {}, _('Client')),
				E('th', {}, _('Domain')),
				E('th', {}, _('Type')),
				E('th', {}, _('Status')),
				E('th', {}, _('RCODE')),
				E('th', {}, _('Answer')),
				E('th', {}, _('Latency')),
				E('th', {}, _('Quick Override'))
			])),
			this.logBody
		]);

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 10px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('Live DNS Query Log')),
				E('span', { 'style': 'font-size: 85%; opacity: 0.7;' }, _('Auto-refresh every 5 seconds')),
				E('div', { 'style': 'margin-left: auto;' }, this.pollToggleBtn)
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Logs come from the DNS Tap in-memory ring buffer and keep the real client source IP. Add a direct, proxy, block, or allow top override for any domain in one click; the backend compiles, validates, and hot-reloads.')),
			E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0;' }, [
				qInput,
				clientInput,
				statusSel,
				E('label', { 'style': 'display: inline-flex; align-items: center; gap: 4px;' }, [
					_('Limit'),
					limitSel
				]),
				filterBtn
			]),
			this.logErrorBox,
			E('div', { 'style': 'overflow-x: auto;' }, table),
			this.logPagerBox
		]);
	},

	renderLogRows: function() {
		if (!this.logBody)
			return;
		var self = this;
		while (this.logBody.firstChild)
			this.logBody.removeChild(this.logBody.firstChild);

		if (this.logErrorBox) {
			while (this.logErrorBox.firstChild)
				this.logErrorBox.removeChild(this.logErrorBox.firstChild);
			if (this.logsResult && this.logsResult.error) {
				this.logErrorBox.appendChild(E('div', {
					'style': 'padding: 8px 12px; border-left: 4px solid #d9534f; margin-bottom: 8px;'
				}, [
					E('span', {}, _('Log API unavailable: ') + this.logsResult.error),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'style': 'padding: 2px 8px;',
						'click': function() { self.applyFilters(); }
					}, _('Retry'))
				]));
			}
		}

		if (this.logPagerBox) {
			while (this.logPagerBox.firstChild)
				this.logPagerBox.removeChild(this.logPagerBox.firstChild);
		}

		var items = (this.logsResult && Array.isArray(this.logsResult.items)) ? this.logsResult.items : [];
		var pageSize = this.logPageSize || 25;
		var pageCount = Math.max(1, Math.ceil(items.length / pageSize));
		if (this.logPage > pageCount)
			this.logPage = pageCount;
		if (this.logPage < 1)
			this.logPage = 1;

		if (!items.length) {
			var emptyText = (this.logsResult && this.logsResult.error)
				? _('Unable to fetch DNS query logs.')
				: _('No matching DNS query logs.');
			this.logBody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '9', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' }, emptyText)
			]));
			return;
		}

		var start = (this.logPage - 1) * pageSize;
		var pageItems = items.slice(start, start + pageSize);

		pageItems.forEach(function(item) {
			var domain = trim(item.domain) || '—';
			var answers = Array.isArray(item.answers) ? item.answers.join(', ') : (item.answers ? String(item.answers) : '');
			var clientText = item.client_name
				? String(item.client_name) + ' (' + String(item.client_ip || '') + ')'
				: String(item.client_ip || '—');

			var btnGroup = E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 4px;' });
			[
				['direct', 'cbi-button-action'],
				['proxy', 'cbi-button-neutral'],
				['block', 'cbi-button-negative'],
				['allow', 'cbi-button-positive']
			].forEach(function(def) {
				btnGroup.appendChild(E('button', {
					'class': 'btn cbi-button ' + def[1],
					'style': 'padding: 2px 6px; font-size: 85%;',
					'click': function() {
						self.doQuickOverride(def[0], domain, btnGroup);
					}
				}, shortActionLabel(def[0])));
			});

			self.logBody.appendChild(E('tr', {}, [
				E('td', { 'style': 'white-space: nowrap;' }, formatTime(item.ts)),
				E('td', { 'style': 'word-break: break-all;' }, clientText),
				E('td', { 'style': 'font-family: monospace; word-break: break-all;' }, domain),
				E('td', {}, item.qtype || '—'),
				E('td', { 'style': 'color: ' + statusColor(item.status) + '; font-weight: 600; white-space: nowrap;' }, statusLabel(item.status)),
				E('td', {}, item.rcode || '—'),
				E('td', { 'style': 'max-width: 260px; word-break: break-all; font-family: monospace;' }, answers || '—'),
				E('td', { 'style': 'white-space: nowrap;' }, formatLatency(item.latency_us)),
				E('td', {}, btnGroup)
			]));
		});

		if (this.logPagerBox) {
			this.logPagerBox.appendChild(chordUI.pager(
				items.length,
				this.logPage,
				pageSize,
				function(page) {
					self.logPage = page;
					self.renderLogRows();
				},
				function(size) {
					self.logPageSize = size;
					self.logPage = 1;
					self.renderLogRows();
				}
			));
		}
	},

	applyFilters: function() {
		if (!this.logBody)
			return Promise.resolve();
		var self = this;
		this.logPage = 1;
		while (this.logBody.firstChild)
			this.logBody.removeChild(this.logBody.firstChild);
		this.logBody.appendChild(E('tr', {}, [
			E('td', { 'colspan': '9', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' }, _('Loading...'))
		]));
		return fetchLogs(this.filters).then(function(res) {
			self.logsResult = res;
			self.renderLogRows();
		});
	},

	togglePoll: function() {
		this._paused = !this._paused;
		if (this.pollToggleBtn)
			this.pollToggleBtn.textContent = this._paused ? _('Resume Auto-Refresh') : _('Pause Auto-Refresh');
	},

	refreshStats: function() {
		var self = this;
		return fetchStats().then(function(res) {
			self.statsResult = res;
			self.renderStats();
		});
	},

	refreshLogs: function() {
		var self = this;
		return fetchLogs(this.filters).then(function(res) {
			self.logsResult = res;
			self.renderLogRows();
		});
	},

	doQuickOverride: function(action, domain, btnGroup) {
		var self = this;
		if (this._quickBusy)
			return;
		this._quickBusy = true;
		var btns = Array.prototype.slice.call(btnGroup.querySelectorAll('button'));
		btns.forEach(function(b) { b.disabled = true; });

		callQuickOverride(action, domain, '').then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Quick override failed'));
			ui.addNotification(null, E('p', {}, _('Top override added: ') + shortActionLabel(action) + ' - ' + domain), 'success');
			return self.refreshStats();
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('Quick override failed: ') + errText(e)), 'error');
		}).then(function() {
			self._quickBusy = false;
			btns.forEach(function(b) { b.disabled = false; });
		});
	},

	updateAdblock: function(btn) {
		var self = this;
		if (this._updating)
			return;
		this._updating = true;
		var original = btn.textContent;
		btn.disabled = true;
		btn.textContent = _('Updating...');

		this.saveSettings().then(function() {
			return callUpdateAdblock();
		}).then(function(raw) {
			var res = unwrapResult(raw);
			if (res === false || (res && res.ok === false))
				throw new Error((res && res.error) || _('Preset update failed'));
			var msg = _('.mrs presets updated.');
			if (res && res.warning)
				msg += ' ' + String(res.warning);
			if (res && Array.isArray(res.warnings) && res.warnings.length)
				msg += ' ' + _('Warning: ') + res.warnings.join(_('; '));
			ui.addNotification(null, E('p', {}, msg), 'success');
			return self.refreshStats();
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('.mrs preset update failed: ') + errText(e)), 'error');
		}).then(function() {
			self._updating = false;
			btn.disabled = false;
			btn.textContent = original;
		});
	},

	buildContent: function() {
		var self = this;

		chordUI.ensureStyles();

		var logsPane = E('div', {}, [
			this.buildStatsSection(),
			this.buildLogsSection()
		]);

		var tabsEl = chordUI.tabs([
			{ key: 'logs', label: _('Live Query Logs'), content: logsPane },
			{ key: 'presets', label: _('.mrs Presets'), content: this.buildPresetsSection() },
			{ key: 'settings', label: _('Adblock Settings'), content: this.buildSettingsSection() }
		], this.activeTab, function(key) {
			self.activeTab = key;
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Adblock and Query Logs')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Manage single-core DNS-level adblock .mrs presets, blocking statistics, and live query logs from the DNS Tap.')),
			tabsEl,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveApply(ev, '0'); }
					}, _('Save & Apply')),
					E('button', {
						'class': 'btn cbi-button cbi-button-save',
						'click': function(ev) { self.handleSave(ev); }
					}, _('Save')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) { self.handleReset(ev); }
					}, _('Revert Changes'))
				])
			])
		]);
	},

	render: function(data) {
		var self = this;
		this.initState(data);
		chordUI.ensureStyles();
		this.root = E('div', { 'class': 'chord-adblock-view' });
		this.root.appendChild(this.buildContent());
		this.renderStats();
		this.renderLogRows();

		poll.add(function() {
			if (self._pollBusy || self._paused)
				return Promise.resolve();
			self._pollBusy = true;
			return Promise.all([self.refreshStats(), self.refreshLogs()]).then(function() {
				self._pollBusy = false;
			}, function() {
				self._pollBusy = false;
			});
		}, 5);

		return this.root;
	},

	validateSettings: function() {
		var s = this.settings;

		if (s.enabled && (!Array.isArray(s.presets) || !s.presets.length))
			return Promise.reject(new Error(_('Enable at least one .mrs preset, or turn off the adblock master switch.')));

		if (['nxdomain', 'refused', 'success'].indexOf(s.block_action) < 0)
			return Promise.reject(new Error(_('Invalid block action.')));

		var interval = trim(s.update_interval_hours);
		if (!/^\d+$/.test(interval) || parseInt(interval, 10) < 1 || parseInt(interval, 10) > 8760)
			return Promise.reject(new Error(_('Update interval must be an integer from 1 to 8760 hours.')));

		var ring = trim(s.ring_capacity);
		if (!/^\d+$/.test(ring) || parseInt(ring, 10) < 100 || parseInt(ring, 10) > 100000)
			return Promise.reject(new Error(_('Ring buffer capacity must be an integer from 100 to 100000.')));

		for (var i = 0; i < s.presets.length; i++) {
			var id = trim(s.presets[i]);
			if (!/^[A-Za-z0-9._-]+$/.test(id) || id.length > 128 || id.indexOf('..') >= 0)
				return Promise.reject(new Error(_('Preset IDs may contain only letters, digits, dots, underscores, and hyphens, with no consecutive dots: ') + id));
		}

		return Promise.resolve();
	},

	saveSettings: function() {
		var s = this.settings;
		return this.validateSettings().then(function() {
			var presets = s.presets.map(trim).filter(function(x, idx, arr) { return x.length > 0 && arr.indexOf(x) === idx; });
			uci.set('chord', 'adblock', 'enabled', s.enabled ? '1' : '0');
			uci.set('chord', 'adblock', 'block_action', s.block_action);
			uci.set('chord', 'adblock', 'auto_update', s.auto_update ? '1' : '0');
			uci.set('chord', 'adblock', 'update_interval_hours', trim(s.update_interval_hours));
			uci.set('chord', 'adblock', 'ring_capacity', trim(s.ring_capacity));
			uci.set('chord', 'adblock', 'preset', presets.length ? presets : '');
			return uci.save();
		});
	},

	handleSave: function() {
		return this.saveSettings().then(function() {
			ui.addNotification(null, E('p', {}, _('Adblock settings saved.')), 'info');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('Operation failed: ') + errText(e)), 'error');
		});
	},

	handleSaveApply: function(ev, mode) {
		return this.saveSettings().then(function() {
			return ui.changes.apply(mode == '0');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('Operation failed: ') + errText(e)), 'error');
			return Promise.resolve();
		});
	},

	handleReset: function() {
		window.location.reload();
		return Promise.resolve();
	}
});
