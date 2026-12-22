'use strict';

'require view';
'require ui';
'require rpc';
'require uci';
'require poll';
'require chord.ui as chordUi';

var callStatus = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'status',
	expect: {}
});

var callRunAudit = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'run_audit',
	expect: {}
});

var callStopAudit = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'stop_audit',
	expect: {}
});

var callAuditLog = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'audit_log',
	params: ['lines'],
	expect: {}
});

var callResults = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'results'
});

var callAggStats = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'agg_stats',
	params: ['kind', 'q', 'page', 'page_size'],
	expect: {}
});

var callFlushAgg = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'flush_agg',
	expect: {}
});

var callClearAgg = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'clear_agg',
	expect: {}
});

var callApply = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'apply',
	expect: {},
	timeout: 60
});

function trim(s) {
	return String(s == null ? '' : s).trim();
}

function toBool(v, def) {
	if (v == null || v === '')
		return !!def;
	if (typeof v === 'boolean')
		return v;
	var s = trim(v).toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on' || s === 'enabled';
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

function notify(type, message) {
	ui.addNotification(null, E('p', {}, message), type);
}

function clearNode(node) {
	if (!node)
		return;
	while (node.firstChild)
		node.removeChild(node.firstChild);
}

function pad2(n) {
	return n < 10 ? '0' + n : String(n);
}

function fmtTime(ts) {
	var n = Number(ts);
	if (!isFinite(n) || n <= 0)
		return _('Never');
	if (n > 1e12)
		n = Math.floor(n / 1000);
	var d = new Date(n * 1000);
	if (isNaN(d.getTime()))
		return _('Never');
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
		' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function fmtNumber(n) {
	var v = Number(n);
	if (!isFinite(v) || v < 0)
		v = 0;
	return String(v);
}

function serviceLabel(key) {
	var k = trim(key).toLowerCase();
	if (k === 'openai')
		return _('OpenAI');
	if (k === 'claude')
		return _('Claude');
	if (k === 'gemini')
		return _('Gemini');
	if (k === 'netflix')
		return _('Netflix');
	if (k === 'disney')
		return _('Disney+');
	if (k === 'youtube')
		return _('YouTube');
	return trim(key);
}

function ipTypeLabel(type) {
	var t = trim(type).toLowerCase();
	if (t === 'residential')
		return _('Residential/ISP');
	if (t === 'mobile')
		return _('Mobile');
	if (t === 'datacenter')
		return _('Datacenter/Hosting');
	return _('Unknown');
}

function ipTypeTone(type) {
	var t = trim(type).toLowerCase();
	if (t === 'residential')
		return 'green';
	if (t === 'mobile')
		return 'blue';
	if (t === 'datacenter')
		return 'red';
	return 'gray';
}

function gradeTone(grade) {
	var g = trim(grade).toLowerCase();
	if (g === 's' || g === 'a' || g === 'b' || g === 'c' || g === 'd')
		return g;
	return 'gray';
}

function normalizeStatus(raw) {
	var res = unwrapResult(raw);
	if (!res || typeof res !== 'object' || res.ok === false) {
		return {
			ok: false,
			error: (res && res.error) || _('Status unavailable'),
			monitor_running: false,
			monitor_pid: 0,
			audit_running: false,
			audit_pid: 0,
			results_ready: false,
			results_mtime: 0,
			audit_log_exists: false,
			pure_file_exists: false,
			persist: false,
			persist_dir: '',
			agg_dir: '',
			log_level: 'info',
			hits_total: 0,
			hits_unique: 0,
			dns_total: 0,
			dns_unique: 0,
			errs_total: 0,
			errs_unique: 0,
			cursor: 0,
			summary_timestamp: 0,
			last_event: 0
		};
	}
	return {
		ok: true,
		error: '',
		monitor_running: !!res.monitor_running,
		monitor_pid: Number(res.monitor_pid) || 0,
		audit_running: !!res.audit_running,
		audit_pid: Number(res.audit_pid) || 0,
		results_ready: !!res.results_ready,
		results_mtime: Number(res.results_mtime) || 0,
		audit_log_exists: !!res.audit_log_exists,
		pure_file_exists: !!res.pure_file_exists,
		persist: toBool(res.persist, false),
		persist_dir: trim(res.persist_dir),
		agg_dir: trim(res.agg_dir),
		log_level: trim(res.log_level) || 'info',
		hits_total: Number(res.hits_total) || 0,
		hits_unique: Number(res.hits_unique) || 0,
		dns_total: Number(res.dns_total) || 0,
		dns_unique: Number(res.dns_unique) || 0,
		errs_total: Number(res.errs_total) || 0,
		errs_unique: Number(res.errs_unique) || 0,
		cursor: Number(res.cursor) || 0,
		summary_timestamp: Number(res.summary_timestamp) || 0,
		last_event: Number(res.last_event) || 0
	};
}

function normalizeResults(raw) {
	var res = unwrapResult(raw);
	if (!res || typeof res !== 'object' || res.ok === false ||
	    !res.summary || !Array.isArray(res.nodes)) {
		return {
			available: false,
			error: (res && res.error) || '',
			summary: null,
			nodes: [],
			timestamp: 0,
			provider_counts: {}
		};
	}
	return {
		available: true,
		error: '',
		summary: res.summary,
		nodes: res.nodes,
		timestamp: Number(res.timestamp) || 0,
		provider_counts: res.provider_counts || res.summary.provider_counts || {}
	};
}

function safeRpc(promise) {
	return Promise.resolve(promise).catch(function(e) {
		return { ok: false, error: errText(e) };
	});
}

function kpiCard(label, value, hint) {
	var children = [
		E('div', { 'class': 'chord-kpi-label' }, label),
		E('div', { 'class': 'chord-kpi-value' }, value == null ? _('N/A') : String(value))
	];
	if (hint)
		children.push(E('div', { 'class': 'chord-muted' }, hint));
	return E('div', { 'class': 'chord-kpi' }, children);
}

function field(title, control, hint) {
	var children = [
		E('label', { 'class': 'chord-field-title' }, title),
		control
	];
	if (hint)
		children.push(E('label', { 'class': 'chord-hint' }, hint));
	return E('div', { 'class': 'chord-field' }, children);
}

function checkboxField(label, checked, onChange) {
	var cb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
	cb.checked = !!checked;
	cb.addEventListener('change', function() {
		onChange(cb.checked);
	});
	return E('label', { 'class': 'chord-field-inline' }, [
		cb,
		E('span', {}, label)
	]);
}

function textInput(type, value, width, onInput, placeholder, minVal, maxVal) {
	var input = E('input', {
		'type': type,
		'class': 'cbi-input-text',
		'style': 'width:' + width,
		'value': value == null ? '' : String(value),
		'placeholder': placeholder || ''
	});
	if (minVal != null)
		input.setAttribute('min', String(minVal));
	if (maxVal != null)
		input.setAttribute('max', String(maxVal));
	input.addEventListener('input', function() {
		onInput(input.value);
	});
	input.addEventListener('change', function() {
		onInput(input.value);
	});
	return input;
}

function selectInput(options, current, width, onChange) {
	var sel = E('select', {
		'class': 'cbi-input-select',
		'style': 'width:' + width
	});
	options.forEach(function(opt) {
		var o = E('option', { 'value': String(opt[0]) }, opt[1]);
		if (String(opt[0]) === String(current))
			o.selected = true;
		sel.appendChild(o);
	});
	sel.addEventListener('change', function() {
		onChange(sel.value);
	});
	return sel;
}

function uciString(section, option, def) {
	var v = uci.get('chord_cleanip', section, option);
	if (v == null || v === '')
		return def;
	if (Array.isArray(v))
		return v.join(',');
	return String(v);
}

function readSettings() {
	return {
		audit_enabled: toBool(uciString('audit', 'enabled', '1'), true),
		schedule: uciString('audit', 'schedule', 'daily'),
		weekday: uciString('audit', 'weekday', '1'),
		hour: uciString('audit', 'hour', '3'),
		minute: uciString('audit', 'minute', '0'),
		workers: uciString('audit', 'workers', '4'),
		timeout_sec: uciString('audit', 'timeout_sec', '8'),
		min_grade: uciString('audit', 'min_grade', 'B'),
		update_pure_group: toBool(uciString('audit', 'update_pure_group', '1'), true),
		pure_min_nodes: uciString('audit', 'pure_min_nodes', '5'),
		skip_providers: uciString('audit', 'skip_providers', ''),
		probe_streaming: toBool(uciString('audit', 'probe_streaming', '1'), true),
		tg_enabled: toBool(uciString('audit', 'tg_enabled', '0'), false),
		tg_bot_token: uciString('audit', 'tg_bot_token', ''),
		tg_chat_id: uciString('audit', 'tg_chat_id', ''),
		tg_proxy: uciString('audit', 'tg_proxy', ''),
		monitor_enabled: toBool(uciString('monitor', 'enabled', '1'), true),
		log_level: uciString('monitor', 'log_level', 'info'),
		persist: toBool(uciString('monitor', 'persist', '0'), false),
		flush_interval: uciString('monitor', 'flush_interval', '60'),
		persist_dir: uciString('monitor', 'persist_dir', '/etc/chord/cleanip/agg'),
		api_url: uciString('monitor', 'api_url', 'http://127.0.0.1:9090'),
		helper_url: uciString('monitor', 'helper_url', 'http://127.0.0.1:1058')
	};
}

function clampNum(value, def, min, max) {
	var n = parseInt(trim(value), 10);
	if (!isFinite(n))
		n = def;
	if (n < min)
		n = min;
	if (n > max)
		n = max;
	return String(n);
}

return view.extend({
	load: function() {
		return Promise.all([
			safeRpc(callStatus()),
			safeRpc(callResults()),
			uci.load('chord_cleanip').catch(function() {})
		]);
	},

	render: function(loaded) {
		var self = this;
		loaded = loaded || [];

		chordUi.ensureStyles();

		this.status = normalizeStatus(loaded[0]);
		this.results = normalizeResults(loaded[1]);
		this.state = {
			tab: 'audit',
			audit: {
				grade: 'all',
				q: '',
				page: 1,
				pageSize: 25,
				logOpen: false,
				log: '',
				logLoading: false
			},
			agg: {
				kind: 'hits',
				q: '',
				page: 1,
				pageSize: 25,
				data: null,
				error: null,
				loading: false
			}
		};
		this._auditPrevRunning = !!this.status.audit_running;
		this._aggTimer = null;

		this.rootNode = E('div', { 'class': 'chord-cleanip' });
		this.topNode = E('div');
		this.bodyNode = E('div');
		this.rootNode.appendChild(this.topNode);
		this.rootNode.appendChild(this.bodyNode);

		this.renderTop();
		this.renderTab();

		poll.add(function() {
			return self.poll();
		}, 4);

		return this.rootNode;
	},

	renderTop: function() {
		var self = this;
		clearNode(this.topNode);

		var tabsNode = chordUi.tabs([
			{ id: 'audit', title: _('Node Purity Audit') },
			{ id: 'agg', title: _('Aggregated Analytics') },
			{ id: 'settings', title: _('Settings') }
		], this.state.tab, function(id) {
			self.switchTab(id);
		});

		this.topNode.appendChild(E('h2', {}, _('Clean IP & Analytics')));
		this.topNode.appendChild(E('div', { 'class': 'cbi-map-descr' },
			_('Audit proxy node exit quality and inspect aggregated rule, DNS and dial-error analytics.')));
		this.topNode.appendChild(tabsNode);
	},

	switchTab: function(id) {
		if (this.state.tab === id)
			return;
		this.state.tab = id;
		this.renderTop();
		this.renderTab();
	},

	renderTab: function() {
		clearNode(this.bodyNode);
		this.runBtn = null;
		this.stopBtn = null;
		this.auditStateNode = null;
		this.auditTableNode = null;
		this.auditLogPre = null;
		this.auditLogBtn = null;
		this.monitorBarNode = null;
		this.aggTableNode = null;
		this.settingsDraft = null;

		if (this.state.tab === 'audit')
			this.renderAuditTab();
		else if (this.state.tab === 'agg')
			this.renderAggTab();
		else
			this.renderSettingsTab();
	},

	poll: function() {
		var self = this;
		return safeRpc(callStatus()).then(function(raw) {
			var st = normalizeStatus(raw);
			if (st.ok)
				self.status = st;
			self.updateRunButtons();
			self.updateMonitorBar();
			if (self.state.tab === 'audit' && self.state.audit.logOpen)
				self.refreshAuditLog(true);

			var isRunning = !!self.status.audit_running;
			var wasRunning = self._auditPrevRunning;
			self._auditPrevRunning = isRunning;
			if (wasRunning && !isRunning) {
				return self.refreshResults().then(function() {
					if (self.state.tab === 'audit')
						self.renderAuditTab();
				});
			}
		}).catch(function() {});
	},

	refreshStatus: function() {
		var self = this;
		return safeRpc(callStatus()).then(function(raw) {
			var st = normalizeStatus(raw);
			if (st.ok)
				self.status = st;
			self._auditPrevRunning = !!self.status.audit_running;
			self.updateRunButtons();
			self.updateMonitorBar();
			return self.status;
		});
	},

	refreshResults: function() {
		var self = this;
		return safeRpc(callResults()).then(function(raw) {
			self.results = normalizeResults(raw);
			return self.results;
		});
	},

	updateRunButtons: function() {
		var running = !!(this.status && this.status.audit_running);
		if (this.runBtn) {
			this.runBtn.style.display = running ? 'none' : '';
			this.runBtn.disabled = running;
		}
		if (this.stopBtn) {
			this.stopBtn.style.display = running ? '' : 'none';
			this.stopBtn.disabled = !running;
		}
		if (this.auditStateNode) {
			clearNode(this.auditStateNode);
			this.auditStateNode.appendChild(chordUi.badge(
				running ? _('Running') : _('Idle'),
				running ? 'blue' : 'gray'
			));
			if (running && this.status.audit_pid)
				this.auditStateNode.appendChild(E('span', { 'class': 'chord-muted' },
					_('PID') + ' ' + this.status.audit_pid));
		}
	},

	handleRunAudit: function() {
		var self = this;
		if (this.runBtn)
			this.runBtn.disabled = true;
		return safeRpc(callRunAudit()).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Failed to start audit'));
			notify('info', res.already_running ? _('Audit is already running') : _('Audit started'));
			return self.refreshStatus();
		}).then(function() {
			if (self.state.tab === 'audit')
				self.renderAuditTab();
		}).catch(function(e) {
			notify('error', _('Failed to start audit') + ': ' + errText(e));
			if (self.runBtn)
				self.runBtn.disabled = false;
		});
	},

	handleStopAudit: function() {
		var self = this;
		return safeRpc(callStopAudit()).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Failed to stop audit'));
			notify('info', _('Audit stopped'));
			return self.refreshStatus();
		}).then(function() {
			if (self.state.tab === 'audit')
				self.renderAuditTab();
		}).catch(function(e) {
			notify('error', _('Failed to stop audit') + ': ' + errText(e));
		});
	},

	refreshAuditLog: function(silent) {
		var self = this;
		if (this.state.audit.logLoading)
			return Promise.resolve();
		this.state.audit.logLoading = true;
		return safeRpc(callAuditLog(200)).then(function(raw) {
			var res = unwrapResult(raw) || {};
			self.state.audit.logLoading = false;
			if (res.ok === false) {
				if (!silent)
					notify('error', _('Failed to load audit log') + ': ' + (res.error || _('Unknown error')));
				return;
			}
			self.state.audit.log = res.log || '';
			if (self.auditLogPre) {
				self.auditLogPre.textContent = self.state.audit.log || _('No log output yet.');
				self.auditLogPre.scrollTop = self.auditLogPre.scrollHeight;
			}
		}).catch(function(e) {
			self.state.audit.logLoading = false;
			if (!silent)
				notify('error', _('Failed to load audit log') + ': ' + errText(e));
		});
	},

	renderAuditTab: function() {
		var self = this;
		var state = this.state.audit;
		var wrap = this.bodyNode;
		clearNode(wrap);

		// Summary KPI section
		var summaryChildren = [];
		if (!this.results.available) {
			summaryChildren.push(E('div', { 'class': 'chord-muted' },
				_('No audit results yet. Click "Run Audit" to start.')));
		} else {
			summaryChildren.push(this.buildSummaryCards());
		}
		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Audit Summary')),
			E('div', {}, summaryChildren)
		]));

		// Node results section
		this.runBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleRunAudit(); }
		}, _('Run Audit'));

		this.stopBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() { return self.handleStopAudit(); }
		}, _('Stop Audit'));

		this.auditStateNode = E('span', {});

		var gradeSel = selectInput([
			['all', _('All Grades')],
			['S', _('S')],
			['A', _('A')],
			['B', _('B')],
			['C', _('C')],
			['D', _('D')]
		], state.grade, chordUi.WIDTH.small, function(val) {
			state.grade = val;
			state.page = 1;
			self.updateAuditTable();
		});

		var qInput = textInput('search', state.q, chordUi.WIDTH.wide, function(val) {
			state.q = val;
			state.page = 1;
			self.updateAuditTable();
		}, _('Filter by node, IP, ISP or country'));
		qInput.setAttribute('class', 'cbi-input-text');

		var toolbar = E('div', { 'class': 'chord-toolbar' }, [
			this.runBtn,
			this.stopBtn,
			this.auditStateNode,
			E('label', {}, [
				E('span', {}, _('Grade')),
				gradeSel
			]),
			E('label', {}, [
				E('span', {}, _('Search')),
				qInput
			])
		]);

		this.auditTableNode = E('div');
		this.auditLogPre = E('pre', {
			'class': 'chord-log',
			'style': state.logOpen ? '' : 'display:none;'
		}, state.log || _('No log output yet.'));

		this.auditLogBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() {
				state.logOpen = !state.logOpen;
				self.auditLogPre.style.display = state.logOpen ? '' : 'none';
				self.auditLogBtn.textContent = state.logOpen ? _('Hide Audit Log') : _('Show Audit Log');
				if (state.logOpen)
					self.refreshAuditLog(false);
			}
		}, state.logOpen ? _('Hide Audit Log') : _('Show Audit Log'));

		var drawer = E('div', { 'class': 'chord-drawer' }, [
			E('div', { 'class': 'chord-drawer-head' }, [this.auditLogBtn]),
			this.auditLogPre
		]);

		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Node Purity Results')),
			toolbar,
			this.auditTableNode,
			drawer
		]));

		this.updateRunButtons();
		this.updateAuditTable();
		if (state.logOpen && !state.log)
			this.refreshAuditLog(true);
	},

	buildSummaryCards: function() {
		var summary = this.results.summary || {};
		var nodes = this.results.nodes || [];
		var grades = summary.grade_counts || {};
		var cards = [];
		var total = summary.total != null ? summary.total : nodes.length;
		var online = summary.online != null ? summary.online : 0;
		var offline = summary.offline != null ? summary.offline : Math.max(0, total - online);
		cards.push(kpiCard(_('Total Nodes'), fmtNumber(total)));
		cards.push(kpiCard(_('Online'), fmtNumber(online), _('Offline') + ': ' + fmtNumber(offline)));
		cards.push(kpiCard(_('Pure Nodes'), fmtNumber(summary.pure || 0),
			_('Min Grade') + ': ' + (summary.min_grade || _('N/A'))));
		cards.push(kpiCard(_('Grade S'), fmtNumber(grades.S || 0)));
		cards.push(kpiCard(_('Grade A'), fmtNumber(grades.A || 0)));
		cards.push(kpiCard(_('Grade B'), fmtNumber(grades.B || 0)));
		cards.push(kpiCard(_('Grade C'), fmtNumber(grades.C || 0)));
		cards.push(kpiCard(_('Grade D'), fmtNumber(grades.D || 0)));
		cards.push(kpiCard(_('Mode'), summary.mode === 'isolated' ? _('Isolated') :
			(summary.mode === 'controller' ? _('Controller Fallback') : _('None'))));
		cards.push(kpiCard(_('Last Audit'), fmtTime(this.results.timestamp)));

		var children = [E('div', { 'class': 'chord-kpi-grid' }, cards)];

		var providerCounts = this.results.provider_counts || summary.provider_counts || {};
		var providerKeys = Object.keys(providerCounts || {});
		if (providerKeys.length) {
			var parts = providerKeys.map(function(k) {
				return k + ': ' + fmtNumber(providerCounts[k]);
			}).join(_('; '));
			children.push(E('div', { 'class': 'chord-muted' },
				_('Provider Counts:') + ' ' + parts));
		}
		if (summary.pure_group_message) {
			var pureText = summary.pure_group_updated ? _('Pure group updated') : _('Pure group unchanged');
			children.push(E('div', { 'class': 'chord-muted' },
				pureText + ': ' + summary.pure_group_message));
		}
		return E('div', {}, children);
	},

	filteredNodes: function() {
		var nodes = (this.results && this.results.nodes) || [];
		var state = this.state.audit;
		var q = trim(state.q).toLowerCase();
		var grade = state.grade;
		return nodes.filter(function(node) {
			var g = node && node.purity && node.purity.grade ? String(node.purity.grade).toUpperCase() : '';
			if (grade !== 'all' && g !== grade)
				return false;
			if (!q)
				return true;
			var geo = node.geo || {};
			var hay = [
				node.name, node.provider, node.type, node.exit_ipv4, node.exit_ipv6,
				node.ip_type, geo.country, geo.country_code, geo.city, geo.isp, geo.org, geo.asn
			].join(' ').toLowerCase();
			return hay.indexOf(q) >= 0;
		});
	},

	updateAuditTable: function() {
		var self = this;
		var node = this.auditTableNode;
		if (!node)
			return;
		clearNode(node);

		var state = this.state.audit;
		var filtered = this.filteredNodes();
		var total = filtered.length;
		var pageSize = state.pageSize || 25;
		var pages = Math.max(1, Math.ceil(total / pageSize));
		if (state.page > pages)
			state.page = pages;
		var start = (state.page - 1) * pageSize;
		var rows = filtered.slice(start, start + pageSize);

		if (!this.results.available) {
			node.appendChild(E('div', { 'class': 'chord-muted' },
				_('Run an audit to populate node purity results.')));
			return;
		}
		if (!rows.length) {
			node.appendChild(E('div', { 'class': 'chord-muted' }, _('No matching nodes.')));
		} else {
			node.appendChild(this.buildNodeTable(rows));
		}
		node.appendChild(chordUi.pager({
			page: state.page,
			pageSize: pageSize,
			total: total,
			pageSizes: [25, 50, 100],
			onPage: function(p) {
				state.page = p;
				self.updateAuditTable();
			},
			onPageSize: function(size) {
				state.pageSize = size;
				state.page = 1;
				self.updateAuditTable();
			}
		}));
	},

	buildNodeTable: function(rows) {
		var header = E('tr', {}, [
			E('th', {}, _('Node')),
			E('th', {}, _('Grade')),
			E('th', {}, _('Latency')),
			E('th', {}, _('Exit IPv4')),
			E('th', {}, _('Exit IPv6')),
			E('th', {}, _('Geo / ISP')),
			E('th', {}, _('IP Type')),
			E('th', {}, _('AI / Streaming')),
			E('th', {}, _('Stability'))
		]);

		var bodyRows = rows.map(function(node) {
			var nameCell = E('td', {}, [
				E('strong', {}, node.name || _('Unknown')),
				E('div', { 'class': 'chord-muted' },
					(node.provider || _('default')) + ' / ' + (node.type || _('unknown')))
			]);
			if (!node.online && node.error)
				nameCell.appendChild(E('div', { 'class': 'chord-muted' }, String(node.error)));

			var grade = node.purity && node.purity.grade ? node.purity.grade : 'D';
			var score = node.purity && node.purity.score != null ? node.purity.score : 0;
			var gradeCell = E('td', { 'class': 'nowrap' }, [
				chordUi.badge(grade, gradeTone(grade)),
				E('span', { 'class': 'chord-muted' }, _('Score') + ' ' + String(score))
			]);

			var latency = node.online && node.latency_ms != null
				? fmtNumber(node.latency_ms) + ' ' + _('ms')
				: (node.online ? _('N/A') : _('Offline'));
			var latencyCell = E('td', { 'class': 'num' }, latency);

			var ipv4Cell = E('td', { 'class': 'nowrap' }, node.exit_ipv4 || _('None'));
			var ipv6Cell = E('td', { 'class': 'nowrap' }, node.exit_ipv6 || _('None'));

			var geo = node.geo || null;
			var geoChildren = [];
			if (geo) {
				var place = [geo.country_code, geo.country].filter(function(x) { return !!trim(x); }).join(' ');
				if (!place)
					place = geo.city || _('Unknown');
				geoChildren.push(E('div', {}, place));
				var isp = geo.isp || geo.org || geo.asn || '';
				if (isp)
					geoChildren.push(E('div', { 'class': 'chord-muted' }, isp));
				if (geo.city && place !== geo.city)
					geoChildren.push(E('div', { 'class': 'chord-muted' }, geo.city));
			} else {
				geoChildren.push(E('span', { 'class': 'chord-muted' }, _('Unknown')));
			}
			var geoCell = E('td', {}, geoChildren);

			var typeChildren = [
				chordUi.badge(ipTypeLabel(node.ip_type), ipTypeTone(node.ip_type))
			];
			var flags = node.flags || {};
			if (flags.proxy)
				typeChildren.push(chordUi.badge(_('Proxy Flag'), 'amber'));
			if (flags.vpn)
				typeChildren.push(chordUi.badge(_('VPN Flag'), 'amber'));
			if (flags.hosting)
				typeChildren.push(chordUi.badge(_('Hosting'), 'red'));
			var typeCell = E('td', {}, [E('div', { 'class': 'chord-chips' }, typeChildren)]);

			var probeCell = E('td', {}, this.buildProbeCell(node));

			var stabilityChildren = [];
			if (node.ip_changed) {
				stabilityChildren.push(chordUi.badge(_('IP Changed'), 'amber'));
				if (node.previous_ip)
					stabilityChildren.push(E('div', { 'class': 'chord-muted' }, String(node.previous_ip)));
			} else if (node.online) {
				stabilityChildren.push(chordUi.badge(_('Stable'), 'green'));
			} else {
				stabilityChildren.push(chordUi.badge(_('Offline'), 'red'));
			}
			if (node.ip_changes)
				stabilityChildren.push(E('div', { 'class': 'chord-muted' },
					_('Changes') + ': ' + fmtNumber(node.ip_changes)));
			var stabilityCell = E('td', {}, stabilityChildren);

			return E('tr', {}, [
				nameCell, gradeCell, latencyCell, ipv4Cell, ipv6Cell,
				geoCell, typeCell, probeCell, stabilityCell
			]);
		}, this);

		return E('div', { 'class': 'chord-table-wrap' }, [
			E('table', { 'class': 'chord-table' }, [
				E('thead', {}, [header]),
				E('tbody', {}, bodyRows)
			])
		]);
	},

	buildProbeCell: function(node) {
		if (!node.ai && !node.streaming)
			return E('span', { 'class': 'chord-muted' }, _('Disabled'));
		var children = [];
		if (node.ai) {
			var aiChips = [E('span', { 'class': 'chord-muted' }, _('AI'))];
			Object.keys(node.ai).forEach(function(key) {
				aiChips.push(chordUi.badge(serviceLabel(key), node.ai[key] ? 'green' : 'gray'));
			});
			children.push(E('div', { 'class': 'chord-chips' }, aiChips));
		}
		if (node.streaming) {
			var streamChips = [E('span', { 'class': 'chord-muted' }, _('Streaming'))];
			Object.keys(node.streaming).forEach(function(key) {
				streamChips.push(chordUi.badge(serviceLabel(key), node.streaming[key] ? 'green' : 'gray'));
			});
			children.push(E('div', { 'class': 'chord-chips' }, streamChips));
		}
		return children.length ? E('div', {}, children) : E('span', { 'class': 'chord-muted' }, _('Disabled'));
	},

	// ------------------------------------------------------------------
	// Aggregated Analytics tab
	// ------------------------------------------------------------------

	renderAggTab: function() {
		var self = this;
		var wrap = this.bodyNode;
		var state = this.state.agg;
		clearNode(wrap);
		if (this._aggTimer) {
			clearTimeout(this._aggTimer);
			this._aggTimer = null;
		}

		this.monitorBarNode = E('div');
		this.updateMonitorBar();

		var flushBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleFlushAgg(); }
		}, _('Flush Now'));

		var clearBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() { return self.handleClearAgg(); }
		}, _('Clear Data'));

		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { return self.loadAgg(true); }
		}, _('Refresh'));

		var subItems = [
			['hits', _('Rule Hits')],
			['dns', _('DNS Domains')],
			['errs', _('Dial Errors')]
		];
		var subButtons = subItems.map(function(item) {
			var active = state.kind === item[0];
			return E('button', {
				'type': 'button',
				'class': 'btn cbi-button ' + (active ? 'cbi-button-action' : 'cbi-button-neutral'),
				'click': function() {
					if (state.kind === item[0])
						return;
					state.kind = item[0];
					state.page = 1;
					state.data = null;
					state.error = null;
					self.renderAggTab();
				}
			}, item[1]);
		});

		var qInput = textInput('search', state.q, chordUi.WIDTH.wide, function(val) {
			state.q = val;
			state.page = 1;
			if (self._aggTimer)
				clearTimeout(self._aggTimer);
			self._aggTimer = setTimeout(function() {
				self._aggTimer = null;
				self.loadAgg(false);
			}, 250);
		}, _('Filter keys'));
		qInput.setAttribute('class', 'cbi-input-text');

		var toolbar = E('div', { 'class': 'chord-toolbar' }, [
			flushBtn,
			clearBtn,
			refreshBtn,
			E('label', {}, [
				E('span', {}, _('Search')),
				qInput
			])
		]);

		this.aggTableNode = E('div');

		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Aggregated Analytics')),
			this.monitorBarNode,
			E('div', { 'class': 'chord-subtabs' }, subButtons),
			toolbar,
			this.aggTableNode
		]));

		this.loadAgg(true);
	},

	updateMonitorBar: function() {
		var node = this.monitorBarNode;
		if (!node)
			return;
		clearNode(node);
		var st = this.status || normalizeStatus({});
		var children = [];

		children.push(E('span', {}, [
			E('strong', {}, _('Monitor:')),
			E('span', {}, ' '),
			chordUi.badge(st.monitor_running ? _('Running') : _('Stopped'),
				st.monitor_running ? 'green' : 'red')
		]));
		if (st.monitor_running && st.monitor_pid)
			children.push(E('span', { 'class': 'chord-muted' }, _('PID') + ' ' + st.monitor_pid));
		children.push(E('span', {}, [
			E('strong', {}, _('Persist:')),
			E('span', {}, ' '),
			chordUi.badge(st.persist ? _('Enabled') : _('Disabled'),
				st.persist ? 'blue' : 'gray')
		]));
		if (st.persist && st.persist_dir)
			children.push(E('span', { 'class': 'chord-muted' }, st.persist_dir));
		children.push(E('span', {}, _('Rule Hits') + ' ' + fmtNumber(st.hits_total) +
			' (' + _('unique') + ' ' + fmtNumber(st.hits_unique) + ')'));
		children.push(E('span', {}, _('DNS Queries') + ' ' + fmtNumber(st.dns_total) +
			' (' + _('unique') + ' ' + fmtNumber(st.dns_unique) + ')'));
		children.push(E('span', {}, _('Dial Errors') + ' ' + fmtNumber(st.errs_total) +
			' (' + _('unique') + ' ' + fmtNumber(st.errs_unique) + ')'));
		children.push(E('span', { 'class': 'chord-muted' },
			_('Updated') + ': ' + fmtTime(st.summary_timestamp || st.last_event)));

		node.appendChild(E('div', { 'class': 'chord-status-bar' }, children));
	},

	loadAgg: function(showLoading) {
		var self = this;
		var state = this.state.agg;
		state._req = (state._req || 0) + 1;
		var req = state._req;
		if (showLoading || !state.data) {
			state.loading = true;
			this.updateAggTable();
		}
		return safeRpc(callAggStats(state.kind, state.q, state.page, state.pageSize)).then(function(raw) {
			if (req !== state._req)
				return;
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Request failed'));
			state.data = {
				total: Number(res.total) || 0,
				page: Number(res.page) || state.page,
				page_size: Number(res.page_size) || state.pageSize,
				items: Array.isArray(res.items) ? res.items : []
			};
			state.error = null;
			state.loading = false;
			if (self.state.tab === 'agg')
				self.updateAggTable();
		}).catch(function(e) {
			if (req !== state._req)
				return;
			state.loading = false;
			state.error = errText(e);
			if (self.state.tab === 'agg')
				self.updateAggTable();
		});
	},

	updateAggTable: function() {
		var self = this;
		var node = this.aggTableNode;
		if (!node)
			return;
		clearNode(node);
		var state = this.state.agg;

		if (state.loading && !state.data) {
			node.appendChild(E('div', { 'class': 'chord-muted' }, _('Loading...')));
			return;
		}
		if (state.error && !state.data) {
			node.appendChild(E('div', { 'class': 'chord-muted' },
				_('Failed to load analytics:') + ' ' + state.error));
			return;
		}
		var data = state.data || { total: 0, page: state.page, page_size: state.pageSize, items: [] };
		if (state.error)
			node.appendChild(E('div', { 'class': 'chord-muted' },
				_('Failed to refresh analytics:') + ' ' + state.error));

		if (!data.items.length) {
			node.appendChild(E('div', { 'class': 'chord-muted' }, _('No records.')));
		} else {
			var header = E('tr', {}, [
				E('th', {}, _('Key')),
				E('th', { 'class': 'num' }, _('Count'))
			]);
			var rows = data.items.map(function(item) {
				return E('tr', {}, [
					E('td', {}, String(item.key == null ? '' : item.key)),
					E('td', { 'class': 'num' }, fmtNumber(item.count))
				]);
			});
			node.appendChild(E('div', { 'class': 'chord-table-wrap' }, [
				E('table', { 'class': 'chord-table' }, [
					E('thead', {}, [header]),
					E('tbody', {}, rows)
				])
			]));
		}

		node.appendChild(chordUi.pager({
			page: data.page || 1,
			pageSize: data.page_size || state.pageSize,
			total: data.total || 0,
			pageSizes: [25, 50, 100],
			onPage: function(p) {
				state.page = p;
				self.loadAgg(true);
			},
			onPageSize: function(size) {
				state.pageSize = size;
				state.page = 1;
				self.loadAgg(true);
			}
		}));
	},

	handleFlushAgg: function() {
		var self = this;
		return safeRpc(callFlushAgg()).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Failed to flush analytics'));
			notify('info', _('Flush requested'));
			return self.refreshStatus();
		}).catch(function(e) {
			notify('error', _('Failed to flush analytics') + ': ' + errText(e));
		});
	},

	handleClearAgg: function() {
		var self = this;
		if (typeof window !== 'undefined' && window.confirm &&
		    !window.confirm(_('Clear all aggregated analytics data?')))
			return Promise.resolve();
		return safeRpc(callClearAgg()).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Failed to clear analytics'));
			notify('info', _('Aggregated data cleared'));
			self.state.agg.data = null;
			return self.refreshStatus().then(function() {
				if (self.state.tab === 'agg')
					return self.loadAgg(true);
			});
		}).catch(function(e) {
			notify('error', _('Failed to clear analytics') + ': ' + errText(e));
		});
	},

	// ------------------------------------------------------------------
	// Settings tab
	// ------------------------------------------------------------------

	renderSettingsTab: function() {
		var self = this;
		var wrap = this.bodyNode;
		var draft = readSettings();
		this.settingsDraft = draft;

		// Audit section
		var auditEnabled = checkboxField(_('Enable Scheduled Audit'), draft.audit_enabled, function(v) {
			draft.audit_enabled = v;
		});
		var scheduleSel = selectInput([
			['daily', _('Daily')],
			['weekly', _('Weekly')],
			['hourly', _('Hourly')]
		], draft.schedule, chordUi.WIDTH.small, function(v) {
			draft.schedule = v;
		});
		var weekdaySel = selectInput([
			['0', _('Sunday')],
			['1', _('Monday')],
			['2', _('Tuesday')],
			['3', _('Wednesday')],
			['4', _('Thursday')],
			['5', _('Friday')],
			['6', _('Saturday')]
		], draft.weekday, chordUi.WIDTH.small, function(v) {
			draft.weekday = v;
		});
		var hourInput = textInput('number', draft.hour, chordUi.WIDTH.tiny, function(v) {
			draft.hour = v;
		}, '', 0, 23);
		var minuteInput = textInput('number', draft.minute, chordUi.WIDTH.tiny, function(v) {
			draft.minute = v;
		}, '', 0, 59);
		var workersInput = textInput('number', draft.workers, chordUi.WIDTH.tiny, function(v) {
			draft.workers = v;
		}, '', 1, 32);
		var timeoutInput = textInput('number', draft.timeout_sec, chordUi.WIDTH.small, function(v) {
			draft.timeout_sec = v;
		}, '', 1, 120);
		var minGradeSel = selectInput([
			['S', _('S')],
			['A', _('A')],
			['B', _('B')],
			['C', _('C')],
			['D', _('D')]
		], draft.min_grade, chordUi.WIDTH.small, function(v) {
			draft.min_grade = v;
		});
		var updatePure = checkboxField(_('Update Pure Provider Group'), draft.update_pure_group, function(v) {
			draft.update_pure_group = v;
		});
		var pureMinInput = textInput('number', draft.pure_min_nodes, chordUi.WIDTH.tiny, function(v) {
			draft.pure_min_nodes = v;
		}, '', 0, 1000);
		var skipInput = textInput('text', draft.skip_providers, chordUi.WIDTH.wide, function(v) {
			draft.skip_providers = v;
		}, _('Comma-separated provider names'));
		var probeStreaming = checkboxField(_('Probe AI and Streaming Reachability'), draft.probe_streaming, function(v) {
			draft.probe_streaming = v;
		});

		var auditGrid = E('div', { 'class': 'chord-form-grid' }, [
			field(_('Schedule'), scheduleSel),
			field(_('Weekday'), weekdaySel),
			field(_('Hour'), hourInput),
			field(_('Minute'), minuteInput),
			field(_('Workers'), workersInput),
			field(_('Timeout (seconds)'), timeoutInput),
			field(_('Minimum Purity Grade'), minGradeSel),
			field(_('Pure Group Min Nodes'), pureMinInput),
			field(_('Skip Providers'), skipInput)
		]);
		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Audit Settings')),
			E('div', { 'class': 'chord-callout' }, [
				auditEnabled,
				updatePure,
				probeStreaming
			]),
			auditGrid
		]));

		// Monitor section
		var monitorEnabled = checkboxField(_('Enable Analytics Monitor'), draft.monitor_enabled, function(v) {
			draft.monitor_enabled = v;
		});
		var logLevelSel = selectInput([
			['debug', _('Debug')],
			['info', _('Info')],
			['warning', _('Warning')],
			['error', _('Error')]
		], draft.log_level, chordUi.WIDTH.small, function(v) {
			draft.log_level = v;
		});
		var persistCb = checkboxField(_('Persist Aggregated Data'), draft.persist, function(v) {
			draft.persist = v;
		});
		var flushInput = textInput('number', draft.flush_interval, chordUi.WIDTH.small, function(v) {
			draft.flush_interval = v;
		}, '', 5, 86400);
		var persistDirInput = textInput('text', draft.persist_dir, chordUi.WIDTH.wide, function(v) {
			draft.persist_dir = v;
		});
		var apiUrlInput = textInput('text', draft.api_url, chordUi.WIDTH.wide, function(v) {
			draft.api_url = v;
		});
		var helperUrlInput = textInput('text', draft.helper_url, chordUi.WIDTH.wide, function(v) {
			draft.helper_url = v;
		});

		var monitorGrid = E('div', { 'class': 'chord-form-grid' }, [
			field(_('Log Level'), logLevelSel),
			field(_('Flush Interval (seconds)'), flushInput),
			field(_('Persist Directory'), persistDirInput),
			field(_('Controller API URL'), apiUrlInput),
			field(_('Helper API URL'), helperUrlInput)
		]);
		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Monitor & Aggregation Settings')),
			E('div', { 'class': 'chord-callout' }, [
				monitorEnabled,
				persistCb
			]),
			monitorGrid
		]));

		// Telegram section
		var tgEnabled = checkboxField(_('Enable Telegram Summary'), draft.tg_enabled, function(v) {
			draft.tg_enabled = v;
		});
		var tgTokenInput = textInput('password', draft.tg_bot_token, chordUi.WIDTH.wide, function(v) {
			draft.tg_bot_token = v;
		}, _('Bot token'));
		var tgChatInput = textInput('text', draft.tg_chat_id, chordUi.WIDTH.medium, function(v) {
			draft.tg_chat_id = v;
		}, _('Chat ID'));
		var tgProxyInput = textInput('text', draft.tg_proxy, chordUi.WIDTH.wide, function(v) {
			draft.tg_proxy = v;
		}, _('Optional proxy URL'));

		var tgGrid = E('div', { 'class': 'chord-form-grid' }, [
			field(_('Bot Token'), tgTokenInput),
			field(_('Chat ID'), tgChatInput),
			field(_('Proxy'), tgProxyInput)
		]);
		wrap.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Telegram Notification')),
			E('div', { 'class': 'chord-callout' }, [tgEnabled]),
			tgGrid
		]));

		var saveBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'click': function() { return self.saveSettings(); }
		}, _('Save & Apply'));

		wrap.appendChild(E('div', { 'class': 'chord-form-actions' }, [saveBtn]));
	},

	saveSettings: function() {
		var self = this;
		var d = this.settingsDraft;
		if (!d)
			return Promise.resolve();

		d.hour = clampNum(d.hour, 3, 0, 23);
		d.minute = clampNum(d.minute, 0, 0, 59);
		d.weekday = clampNum(d.weekday, 1, 0, 6);
		d.workers = clampNum(d.workers, 4, 1, 32);
		d.timeout_sec = clampNum(d.timeout_sec, 8, 1, 120);
		d.pure_min_nodes = clampNum(d.pure_min_nodes, 5, 0, 1000);
		d.flush_interval = clampNum(d.flush_interval, 60, 5, 86400);
		if (['daily', 'weekly', 'hourly'].indexOf(d.schedule) < 0)
			d.schedule = 'daily';
		if (['S', 'A', 'B', 'C', 'D'].indexOf(String(d.min_grade).toUpperCase()) < 0)
			d.min_grade = 'B';
		else
			d.min_grade = String(d.min_grade).toUpperCase();
		if (['debug', 'info', 'warning', 'error'].indexOf(d.log_level) < 0)
			d.log_level = 'info';
		if (!trim(d.persist_dir))
			d.persist_dir = '/etc/chord/cleanip/agg';
		if (!trim(d.api_url))
			d.api_url = 'http://127.0.0.1:9090';
		if (!trim(d.helper_url))
			d.helper_url = 'http://127.0.0.1:1058';

		uci.set('chord_cleanip', 'audit', 'enabled', d.audit_enabled ? '1' : '0');
		uci.set('chord_cleanip', 'audit', 'schedule', d.schedule);
		uci.set('chord_cleanip', 'audit', 'weekday', d.weekday);
		uci.set('chord_cleanip', 'audit', 'hour', d.hour);
		uci.set('chord_cleanip', 'audit', 'minute', d.minute);
		uci.set('chord_cleanip', 'audit', 'workers', d.workers);
		uci.set('chord_cleanip', 'audit', 'timeout_sec', d.timeout_sec);
		uci.set('chord_cleanip', 'audit', 'min_grade', d.min_grade);
		uci.set('chord_cleanip', 'audit', 'update_pure_group', d.update_pure_group ? '1' : '0');
		uci.set('chord_cleanip', 'audit', 'pure_min_nodes', d.pure_min_nodes);
		uci.set('chord_cleanip', 'audit', 'skip_providers', d.skip_providers || '');
		uci.set('chord_cleanip', 'audit', 'probe_streaming', d.probe_streaming ? '1' : '0');
		uci.set('chord_cleanip', 'audit', 'tg_enabled', d.tg_enabled ? '1' : '0');
		uci.set('chord_cleanip', 'audit', 'tg_bot_token', d.tg_bot_token || '');
		uci.set('chord_cleanip', 'audit', 'tg_chat_id', d.tg_chat_id || '');
		uci.set('chord_cleanip', 'audit', 'tg_proxy', d.tg_proxy || '');

		uci.set('chord_cleanip', 'monitor', 'enabled', d.monitor_enabled ? '1' : '0');
		uci.set('chord_cleanip', 'monitor', 'log_level', d.log_level);
		uci.set('chord_cleanip', 'monitor', 'persist', d.persist ? '1' : '0');
		uci.set('chord_cleanip', 'monitor', 'flush_interval', d.flush_interval);
		uci.set('chord_cleanip', 'monitor', 'persist_dir', d.persist_dir);
		uci.set('chord_cleanip', 'monitor', 'api_url', d.api_url);
		uci.set('chord_cleanip', 'monitor', 'helper_url', d.helper_url);

		return uci.save().then(function() {
			return Promise.resolve(ui.changes.apply());
		}).then(function() {
			return safeRpc(callApply());
		}).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Failed to apply settings'));
			notify('info', _('Settings saved and applied'));
			return self.refreshStatus();
		}).catch(function(e) {
			notify('error', _('Failed to save settings') + ': ' + errText(e));
		});
	}
});
