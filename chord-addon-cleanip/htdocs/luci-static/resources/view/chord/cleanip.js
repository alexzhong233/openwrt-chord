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

var callTestNotify = rpc.declare({
	object: 'luci.chord.cleanip',
	method: 'test_notify',
	params: ['channel'],
	expect: {},
	timeout: 30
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

function notify(type, message, opts) {
	var t = type || 'info';
	if (typeof chordUi !== 'undefined' && chordUi && typeof chordUi.notify === 'function')
		return chordUi.notify(t, message, opts);
	if (typeof ui.addTimeLimitedNotification === 'function')
		return ui.addTimeLimitedNotification(null, E('p', {}, message), (t === 'error' ? 8000 : 4000), t);
	return ui.addNotification(null, E('p', {}, message), t);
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
	if (k === 'tiktok')
		return _('TikTok');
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

function copyTextToClipboard(text) {
	var val = String(text == null ? '' : text);
	if (!val)
		return;
	if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(val).then(function() {
			notify('info', _('Copied:') + ' ' + val);
		}).catch(function() {
			notify('error', _('Copy failed'));
		});
		return;
	}
	try {
		var ta = document.createElement('textarea');
		ta.value = val;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		notify('info', _('Copied:') + ' ' + val);
	} catch (e) {
		notify('error', _('Copy failed'));
	}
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

function fieldRow(title, control, hint) {
	var children = [control];
	if (hint)
		children.push(E('div', { 'class': 'cbi-value-description' }, hint));
	return E('div', { 'class': 'cbi-value' }, [
		E('label', { 'class': 'cbi-value-title' }, title),
		E('div', { 'class': 'cbi-value-field' }, children)
	]);
}

function checkboxField(label, checked, onChange) {
	var cb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
	cb.checked = !!checked;
	cb.addEventListener('change', function() {
		onChange(cb.checked);
	});
	return E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' }, [
		cb,
		E('span', {}, label)
	]);
}

function textInput(type, value, width, onInput, placeholder, minVal, maxVal) {
	var input = E('input', {
		'type': type,
		'class': 'cbi-input-text',
		'style': 'width:100%;max-width:' + width + ';box-sizing:border-box;',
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
		'style': 'width:100%;max-width:' + width + ';box-sizing:border-box;'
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
		audit_enabled: toBool(uciString('audit', 'enabled', '0'), false),
		schedule: uciString('audit', 'schedule', 'weekly'),
		weekday: uciString('audit', 'weekday', '1'),
		hour: uciString('audit', 'hour', '3'),
		minute: uciString('audit', 'minute', '0'),
		workers: uciString('audit', 'workers', '4'),
		timeout_sec: uciString('audit', 'timeout_sec', '8'),
		min_grade: uciString('audit', 'min_grade', 'B'),
		update_pure_group: toBool(uciString('audit', 'update_pure_group', '0'), false),
		pure_min_nodes: uciString('audit', 'pure_min_nodes', '5'),
		skip_providers: uciString('audit', 'skip_providers', ''),
		probe_streaming: toBool(uciString('audit', 'probe_streaming', '1'), true),
		tg_enabled: toBool(uciString('audit', 'tg_enabled', '0'), false),
		tg_bot_token: uciString('audit', 'tg_bot_token', ''),
		tg_chat_id: uciString('audit', 'tg_chat_id', ''),
		tg_proxy: uciString('audit', 'tg_proxy', ''),
		dt_enabled: toBool(uciString('audit', 'dt_enabled', '0'), false),
		dt_webhook_url: uciString('audit', 'dt_webhook_url', ''),
		dt_secret: uciString('audit', 'dt_secret', ''),
		dt_proxy: uciString('audit', 'dt_proxy', ''),
		dt_dashboard_url: uciString('audit', 'dt_dashboard_url', ''),
		dt_trigger_mode: uciString('audit', 'dt_trigger_mode', 'always'),
		monitor_enabled: toBool(uciString('monitor', 'enabled', '1'), true),
		log_level: uciString('monitor', 'log_level', 'info'),
		persist: toBool(uciString('monitor', 'persist', '0'), false),
		flush_interval: uciString('monitor', 'flush_interval', '1800'),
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
		this.settings = readSettings();
		this.state = {
			audit: {
				grade: 'all',
				type: 'all',
				provider: 'all',
				region: 'all',
				quick: '',
				sortBy: 'score',
				sortDir: 'desc',
				q: '',
				page: 1,
				pageSize: 25
			},
			agg: {
				window: 'all',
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
		this.auditKpiNode = null;
		this.auditFilterBarNode = null;
		this.auditTableNode = null;
		this.aggTableNode = null;
		this.monitorBarNode = null;
		this.auditBannerSlot = null;
		this.settingsDraft = null;

		var auditPane = this.buildAuditPane();
		var aggPane = this.buildAggPane();
		var settingsPane = this.buildSettingsPane();

		var tabsEl = chordUi.tabs([
			{ key: 'audit', label: _('Node Purity Audit'), content: auditPane },
			{ key: 'agg', label: _('Aggregated Analytics'), content: aggPane },
			{ key: 'settings', label: _('Settings'), content: settingsPane }
		], 'audit', function(key) {
			if (key === 'audit') {
				self.refreshStatus().then(function() {
					self.updateAuditTable();
				});
			} else if (key === 'agg') {
				self.loadAgg(true);
			}
		});

		this.rootNode = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Clean IP & Analytics')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Audit proxy node exit quality and inspect aggregated rule, DNS and dial-error analytics.')),
			E('div', { 'class': 'cbi-section' }, [tabsEl])
		]);

		this.updateRunButtons();
		this.updateMonitorBar();
		this.updateAuditBanner();

		poll.add(function() {
			return self.poll();
		}, 4);

		return this.rootNode;
	},

	poll: function() {
		var self = this;
		return safeRpc(callStatus()).then(function(raw) {
			var st = normalizeStatus(raw);
			if (st.ok)
				self.status = st;
			self.updateRunButtons();
			self.updateMonitorBar();

			var isRunning = !!self.status.audit_running;
			var wasRunning = self._auditPrevRunning;
			self._auditPrevRunning = isRunning;
			if (wasRunning && !isRunning) {
				return self.refreshResults().then(function() {
					self.updateAuditTable();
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

	handleRefreshAudit: function() {
		var self = this;
		return Promise.all([this.refreshStatus(), this.refreshResults()]).then(function() {
			self.updateAuditTable();
			notify('info', _('Refreshed.'));
		});
	},

	updateRunButtons: function() {
		var running = !!(this.status && this.status.audit_running);
		if (this.runBtn) {
			this.runBtn.disabled = running;
			this.runBtn.textContent = running ? _('Audit Running...') : _('Run Audit Now');
		}
		if (this.stopBtn) {
			this.stopBtn.style.display = running ? '' : 'none';
			this.stopBtn.disabled = !running;
		}
		if (this.auditStateNode) {
			clearNode(this.auditStateNode);
			if (running) {
				this.auditStateNode.appendChild(chordUi.badge(_('Running'), 'blue'));
				if (this.status.audit_pid)
					this.auditStateNode.appendChild(E('span', { 'class': 'chord-muted' },
						' ' + _('PID') + ' ' + this.status.audit_pid));
			}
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
		}).catch(function(e) {
			notify('error', _('Failed to stop audit') + ': ' + errText(e));
		});
	},

	loadAuditLogInto: function(pre) {
		return safeRpc(callAuditLog(200)).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false) {
				pre.textContent = _('Failed to load audit log') + ': ' + (res.error || _('Unknown error'));
				return;
			}
			pre.textContent = res.log || _('No log output yet.');
			pre.scrollTop = pre.scrollHeight;
		}).catch(function(e) {
			pre.textContent = _('Failed to load audit log') + ': ' + errText(e);
		});
	},

	openAuditLogModal: function() {
		var self = this;
		var pre = E('pre', {
			'style': 'width:100%;max-height:60vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:monospace;font-size:90%;margin:0;padding:10px;border:1px solid rgba(128,128,128,0.3);border-radius:6px;'
		}, _('Loading...'));
		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { self.loadAuditLogInto(pre); }
		}, _('Refresh'));
		var closeBtn = E('button', {
			'type': 'button',
			'class': 'btn',
			'click': function() { ui.hideModal(); }
		}, _('Close'));

		ui.showModal(_('Audit Log'), [
			pre,
			E('div', { 'class': 'right', 'style': 'margin-top:1em;' }, [refreshBtn, closeBtn])
		]);
		this.loadAuditLogInto(pre);
	},

	buildAuditPane: function() {
		var self = this;

		this.auditBannerSlot = E('div');
		this.updateAuditBanner();

		this.runBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleRunAudit(); }
		}, _('Run Audit Now'));

		this.stopBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() { return self.handleStopAudit(); }
		}, _('Stop Audit'));

		this.auditStateNode = E('span', {});

		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { return self.handleRefreshAudit(); }
		}, _('Refresh'));

		var logBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { self.openAuditLogModal(); }
		}, _('View Audit Log'));

		var state = this.state.audit;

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

		var typeSel = selectInput([
			['all', _('All Types')],
			['residential', _('Residential/ISP')],
			['mobile', _('Mobile')],
			['datacenter', _('Datacenter/Hosting')],
			['unknown', _('Unknown')]
		], state.type, chordUi.WIDTH.small, function(val) {
			state.type = val;
			state.page = 1;
			self.updateAuditTable();
		});

		var qInput = E('input', {
			'type': 'search',
			'class': 'cbi-input-text',
			'placeholder': _('Search node, IP, ISP or country'),
			'style': 'width:100%;max-width:' + chordUi.WIDTH.medium + ';box-sizing:border-box;',
			'value': state.q || ''
		});
		qInput.addEventListener('input', function() {
			state.q = qInput.value;
			state.page = 1;
			self.updateAuditTable();
		});

		var toolbar = E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0;'
		}, [
			this.runBtn,
			this.stopBtn,
			this.auditStateNode,
			refreshBtn,
			logBtn,
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
				E('span', {}, _('Grade')), gradeSel
			]),
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
				E('span', {}, _('Type')), typeSel
			]),
			qInput
		]);

		this.auditKpiNode = E('div', { 'style': 'margin:10px 0;' });
		this.auditFilterBarNode = E('div', { 'style': 'margin:8px 0;' });
		this.auditTableNode = E('div', { 'style': 'overflow-x:auto;' });

		this.updateRunButtons();
		this.updateAuditTable();

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Node Purity Audit')),
			this.auditBannerSlot,
			toolbar,
			this.auditKpiNode,
			this.auditFilterBarNode,
			this.auditTableNode
		]);
	},

	updateAuditBanner: function() {
		if (!this.auditBannerSlot)
			return;
		var enabled = !!(this.settings && this.settings.update_pure_group);
		if (!enabled) {
			clearNode(this.auditBannerSlot);
			return;
		}
		clearNode(this.auditBannerSlot);
		this.auditBannerSlot.appendChild(E('div', {
			'style': 'border:1px solid rgba(180,83,9,0.45);border-left:5px solid #b45309;background:rgba(180,83,9,0.12);border-radius:6px;padding:10px 12px;margin:0 0 10px 0;'
		}, [
			E('strong', {}, _('High-Risk Operation Enabled')),
			E('div', { 'style': 'margin-top:3px;' },
				_('Update Pure Provider Group is a high-risk option. It injects pure nodes only through an independent YAML overlay (30-cleanip-pure.json) and never modifies original subscription profiles.'))
		]));
	},

	buildExitIpMap: function() {
		var nodes = (this.results && this.results.nodes) || [];
		var map = {};
		nodes.forEach(function(n) {
			if (!n || !n.online)
				return;
			var name = n.name || _('Unknown');
			['exit_ipv4', 'exit_ipv6'].forEach(function(field) {
				var ip = trim(n[field]);
				if (!ip)
					return;
				if (!map[ip])
					map[ip] = [];
				map[ip].push(name);
			});
		});
		return map;
	},

	nodeRegionKey: function(node) {
		var geo = (node && node.geo) || {};
		return trim(geo.country_code).toUpperCase() || trim(geo.country) || '';
	},

	nodeHasAi: function(node) {
		if (!node)
			return false;
		if (Number(node.ai_ok) > 0)
			return true;
		if (node.ai && typeof node.ai === 'object') {
			return Object.keys(node.ai).some(function(k) { return !!node.ai[k]; });
		}
		return false;
	},

	nodeHasStreaming: function(node) {
		if (!node)
			return false;
		if (Number(node.streaming_ok) > 0)
			return true;
		if (node.streaming && typeof node.streaming === 'object') {
			return Object.keys(node.streaming).some(function(k) { return !!node.streaming[k]; });
		}
		return false;
	},

	nodeHasCollision: function(node, ipMap) {
		if (!node || !ipMap)
			return false;
		var v4 = trim(node.exit_ipv4);
		var v6 = trim(node.exit_ipv6);
		return (v4 && ipMap[v4] && ipMap[v4].length > 1) ||
			(v6 && ipMap[v6] && ipMap[v6].length > 1);
	},

	renderAuditKpis: function(ipMap) {
		var container = this.auditKpiNode;
		if (!container)
			return;
		clearNode(container);
		var nodes = (this.results && this.results.nodes) || [];
		var summary = (this.results && this.results.summary) || {};
		var total = Number(summary.total != null ? summary.total : nodes.length) || 0;
		var online = Number(summary.online != null ? summary.online : 0);
		var pure = Number(summary.pure != null ? summary.pure : 0);
		var saCount = 0;
		var jumpCount = 0;
		var computedOnline = 0;
		nodes.forEach(function(n) {
			if (!n)
				return;
			if (n.online) {
				computedOnline++;
				var g = n.purity && n.purity.grade ? String(n.purity.grade).toUpperCase() : '';
				if (g === 'S' || g === 'A')
					saCount++;
			}
			if (n.ip_changed)
				jumpCount++;
		});
		if (!summary.online && computedOnline > 0)
			online = computedOnline;
		var collisionIps = Object.keys(ipMap || {}).filter(function(ip) {
			return ipMap[ip] && ipMap[ip].length > 1;
		}).length;

		var cards = [
			{ label: _('Total Nodes'), value: fmtNumber(total), color: '' },
			{ label: _('Online'), value: fmtNumber(online), color: '#15803d' },
			{ label: _('Pure Nodes'), value: fmtNumber(pure), color: '#0369a1' },
			{ label: _('S/A Grade'), value: fmtNumber(saCount), color: '#7e22ce' },
			{ label: _('Shared Exit IPs'), value: fmtNumber(collisionIps), color: collisionIps > 0 ? '#b45309' : '' },
			{ label: _('IP Changed'), value: fmtNumber(jumpCount), color: jumpCount > 0 ? '#b45309' : '' }
		];
		container.appendChild(E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;'
		}, cards.map(function(c) {
			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.28);border-radius:8px;padding:8px 12px;background:rgba(128,128,128,0.05);'
			}, [
				E('div', { 'class': 'chord-muted', 'style': 'font-size:82%;margin-bottom:2px;' }, c.label),
				E('div', {
					'style': 'font-size:135%;font-weight:700;line-height:1.2;' + (c.color ? 'color:' + c.color + ';' : '')
				}, c.value)
			]);
		})));
	},

	renderAuditFilterBars: function() {
		var self = this;
		var container = this.auditFilterBarNode;
		if (!container)
			return;
		clearNode(container);
		var nodes = (this.results && this.results.nodes) || [];
		var state = this.state.audit;

		var provCounts = {};
		var regionCounts = {};
		nodes.forEach(function(n) {
			if (!n)
				return;
			var p = trim(n.provider) || _('default');
			provCounts[p] = (provCounts[p] || 0) + 1;
			var r = self.nodeRegionKey(n);
			if (r)
				regionCounts[r] = (regionCounts[r] || 0) + 1;
		});

		function pill(label, active, onClick) {
			return E('button', {
				'type': 'button',
				'class': active ? 'btn cbi-button cbi-button-action' : 'btn cbi-button cbi-button-neutral',
				'style': 'padding:3px 10px;font-size:88%;border-radius:999px;line-height:1.4;',
				'click': onClick
			}, label);
		}

		var provPills = [pill(_('All Providers') + ' (' + nodes.length + ')', state.provider === 'all', function() {
			state.provider = 'all';
			state.page = 1;
			self.updateAuditTable();
		})];
		Object.keys(provCounts).sort().forEach(function(p) {
			provPills.push(pill(p + ' (' + provCounts[p] + ')', state.provider === p, function() {
				state.provider = p;
				state.page = 1;
				self.updateAuditTable();
			}));
		});

		var quickDefs = [
			['', _('All')],
			['alive', _('Alive Only')],
			['sa', _('S/A Grade')],
			['residential', _('Residential')],
			['ai', _('AI Unlocked')],
			['streaming', _('Streaming Unlocked')],
			['collision', _('Collision & IP Jump')]
		];
		var quickPills = quickDefs.map(function(def) {
			return pill(def[1], state.quick === def[0], function() {
				state.quick = (state.quick === def[0] && def[0] !== '') ? '' : def[0];
				state.page = 1;
				self.updateAuditTable();
			});
		});

		var regionOpts = [['all', _('All Regions')]];
		Object.keys(regionCounts).sort().forEach(function(r) {
			regionOpts.push([r, r + ' (' + regionCounts[r] + ')']);
		});
		var regionSel = selectInput(regionOpts, state.region, chordUi.WIDTH.small, function(val) {
			state.region = val;
			state.page = 1;
			self.updateAuditTable();
		});

		container.appendChild(E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px;'
		}, provPills));
		container.appendChild(E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;'
		}, quickPills.concat([
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;margin-left:4px;' }, [
				E('span', {}, _('Region')), regionSel
			])
		])));
	},

	filteredNodes: function(ipMap) {
		var self = this;
		var nodes = (this.results && this.results.nodes) || [];
		var state = this.state.audit;
		var q = trim(state.q).toLowerCase();
		var grade = state.grade;
		var type = state.type;
		var provider = state.provider;
		var region = state.region;
		var quick = state.quick;
		var list = nodes.filter(function(node) {
			if (!node)
				return false;
			var g = node.purity && node.purity.grade ? String(node.purity.grade).toUpperCase() : '';
			if (grade !== 'all' && g !== grade)
				return false;
			var ipType = trim(node.ip_type).toLowerCase() || 'unknown';
			if (type !== 'all' && ipType !== type)
				return false;
			if (provider !== 'all') {
				var p = trim(node.provider) || _('default');
				if (p !== provider)
					return false;
			}
			if (region !== 'all' && self.nodeRegionKey(node) !== region)
				return false;
			if (quick === 'alive' && !node.online)
				return false;
			if (quick === 'sa' && !(node.online && (g === 'S' || g === 'A')))
				return false;
			if (quick === 'residential' && ipType !== 'residential')
				return false;
			if (quick === 'ai' && !self.nodeHasAi(node))
				return false;
			if (quick === 'streaming' && !self.nodeHasStreaming(node))
				return false;
			if (quick === 'collision' && !(node.ip_changed || self.nodeHasCollision(node, ipMap)))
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
		var sortBy = state.sortBy || 'score';
		var dir = state.sortDir === 'asc' ? 1 : -1;
		list.sort(function(a, b) {
			if (sortBy === 'latency') {
				var la = (a.online && a.latency_ms != null) ? Number(a.latency_ms) : Infinity;
				var lb = (b.online && b.latency_ms != null) ? Number(b.latency_ms) : Infinity;
				if (la !== lb)
					return (la - lb) * dir;
			} else {
				var sa = (a.purity && a.purity.score != null) ? Number(a.purity.score) : -1;
				var sb = (b.purity && b.purity.score != null) ? Number(b.purity.score) : -1;
				if (sa !== sb)
					return (sa - sb) * dir;
			}
			return String(a.name || '').localeCompare(String(b.name || ''));
		});
		return list;
	},

	updateAuditTable: function() {
		var self = this;
		var node = this.auditTableNode;
		if (!node)
			return;
		clearNode(node);

		var ipMap = this.buildExitIpMap();
		this.renderAuditKpis(ipMap);
		this.renderAuditFilterBars();

		var state = this.state.audit;
		var filtered = this.filteredNodes(ipMap);
		var total = filtered.length;
		var pageSize = state.pageSize || 25;
		var pages = Math.max(1, Math.ceil(total / pageSize));
		if (state.page > pages)
			state.page = pages;
		if (state.page < 1)
			state.page = 1;
		var start = (state.page - 1) * pageSize;
		var rows = filtered.slice(start, start + pageSize);

		var tbody;
		if (!this.results.available) {
			tbody = E('tr', {}, E('td', { 'colspan': '8', 'style': 'text-align:center;opacity:0.7;padding:16px;' },
				_('No audit results yet. Click "Run Audit Now" to start.')));
		} else if (!rows.length) {
			tbody = E('tr', {}, E('td', { 'colspan': '8', 'style': 'text-align:center;opacity:0.7;padding:16px;' },
				_('No matching nodes.')));
		} else {
			tbody = rows.map(function(node) {
				return self.buildNodeRow(node, ipMap);
			});
		}

		function sortHeader(label, key) {
			var active = state.sortBy === key;
			var arrow = active ? (state.sortDir === 'asc' ? ' ▲' : ' ▼') : ' ↕';
			return E('th', {
				'style': 'white-space:nowrap;cursor:pointer;user-select:none;',
				'title': _('Click to sort'),
				'click': function() {
					if (state.sortBy === key) {
						state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
					} else {
						state.sortBy = key;
						state.sortDir = key === 'latency' ? 'asc' : 'desc';
					}
					self.updateAuditTable();
				}
			}, label + arrow);
		}

		node.appendChild(E('div', { 'style': 'overflow-x:auto;' }, [
			E('table', { 'class': 'table cbi-section-table', 'style': 'width:100%;min-width:980px;' }, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'min-width:140px;max-width:210px;' }, _('Node')),
					E('th', { 'style': 'white-space:nowrap;' }, _('Provider')),
					E('th', { 'style': 'min-width:210px;' }, _('Exit IP & Region')),
					E('th', { 'style': 'white-space:nowrap;' }, _('IP Type')),
					sortHeader(_('Grade / Score'), 'score'),
					E('th', { 'style': 'min-width:315px;white-space:nowrap;' }, _('AI / Streaming')),
					sortHeader(_('Latency'), 'latency'),
					E('th', { 'style': 'white-space:nowrap;' }, _('Stability'))
				])),
				E('tbody', {}, tbody)
			])
		]));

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

	buildNodeRow: function(node, ipMap) {
		var errStr = (node.error && !node.online) ? String(node.error) : '';
		var nameChildren = [
			E('div', { 'style': 'font-weight:600;word-break:break-word;line-height:1.35;' }, node.name || _('Unknown'))
		];
		if (errStr) {
			nameChildren.push(E('div', {
				'class': 'chord-muted',
				'title': errStr,
				'style': 'max-width:195px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:85%;margin-top:2px;'
			}, errStr));
		}
		var nameCell = E('td', { 'style': 'max-width:210px;vertical-align:middle;' }, nameChildren);

		var providerCell = E('td', { 'style': 'white-space:nowrap;vertical-align:middle;' }, node.provider || _('default'));

		var exitChildren = [];
		var ipv4 = node.exit_ipv4 || '';
		var ipv6 = node.exit_ipv6 || '';
		function renderExitLine(ip, isV6) {
			var shared = (ipMap && ipMap[ip]) || [];
			var items = [
				E('span', {
					'title': ip,
					'style': isV6
						? 'font-family:monospace;font-size:82%;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
						: 'font-family:monospace;white-space:nowrap;'
				}, ip),
				E('button', {
					'type': 'button',
					'class': 'btn',
					'title': _('Copy IP'),
					'style': 'padding:1px 6px;font-size:78%;line-height:1.3;',
					'click': function(ev) {
						if (ev && ev.stopPropagation) ev.stopPropagation();
						copyTextToClipboard(ip);
					}
				}, _('Copy'))
			];
			if (shared.length > 1) {
				var peers = shared.filter(function(n) { return n !== node.name; }).slice(0, 8).join(', ');
				items.push(E('span', {
					'title': _('Shared exit IP with:') + ' ' + peers
				}, chordUi.badge(_('Shared') + ' ×' + shared.length, 'amber')));
			}
			return E('div', {
				'style': 'display:flex;align-items:center;gap:5px;line-height:1.35;' + (isV6 ? 'margin-top:2px;' : '')
			}, items);
		}
		if (ipv4)
			exitChildren.push(renderExitLine(ipv4, false));
		if (ipv6)
			exitChildren.push(renderExitLine(ipv6, true));
		if (!ipv4 && !ipv6)
			exitChildren.push(E('div', { 'class': 'chord-muted' }, _('None')));
		var geo = node.geo || null;
		if (geo) {
			var region = [geo.country_code, geo.country].filter(function(x) { return !!trim(x); }).join(' ');
			if (!region)
				region = geo.city || _('Unknown');
			var regionText = region;
			if (geo.city && region.indexOf(geo.city) < 0)
				regionText += ', ' + geo.city;
			var isp = geo.isp || geo.org || geo.asn || '';
			exitChildren.push(E('div', { 'style': 'font-size:90%;line-height:1.35;margin-top:2px;' }, [
				E('span', {}, regionText),
				isp ? E('span', { 'class': 'chord-muted' }, ' · ' + isp) : E('span', {})
			]));
		} else {
			exitChildren.push(E('div', { 'class': 'chord-muted', 'style': 'font-size:90%;' }, _('Unknown')));
		}
		var exitCell = E('td', { 'style': 'min-width:210px;max-width:280px;vertical-align:middle;' }, exitChildren);

		var ipTypeNorm = trim(node.ip_type).toLowerCase();
		var typeChips = [
			chordUi.badge(ipTypeLabel(node.ip_type), ipTypeTone(node.ip_type))
		];
		var flags = node.flags || {};
		if (flags.proxy)
			typeChips.push(chordUi.badge(_('Proxy Flag'), 'amber'));
		if (flags.vpn)
			typeChips.push(chordUi.badge(_('VPN Flag'), 'amber'));
		if (flags.hosting && ipTypeNorm !== 'datacenter')
			typeChips.push(chordUi.badge(_('Hosting'), 'red'));
		var typeCell = E('td', { 'style': 'white-space:nowrap;vertical-align:middle;' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;' }, typeChips)
		]);

		var grade = node.purity && node.purity.grade ? node.purity.grade : 'D';
		var score = node.purity && node.purity.score != null ? node.purity.score : 0;
		var gradeCell = E('td', { 'style': 'white-space:nowrap;vertical-align:middle;' }, [
			chordUi.badge(grade, gradeTone(grade)),
			E('span', { 'class': 'chord-muted' }, ' ' + _('Score') + ' ' + String(score))
		]);

		var probeCell = E('td', { 'style': 'min-width:315px;vertical-align:middle;' }, this.buildProbeCell(node));

		var latency = node.online && node.latency_ms != null
			? fmtNumber(node.latency_ms) + ' ' + _('ms')
			: (node.online ? _('N/A') : _('Offline'));
		var latencyCell = E('td', { 'style': 'white-space:nowrap;vertical-align:middle;' }, latency);

		var stabilityChildren = [];
		if (node.ip_changed) {
			stabilityChildren.push(chordUi.badge(_('IP Changed'), 'amber'));
			if (node.previous_ip)
				stabilityChildren.push(E('div', { 'class': 'chord-muted', 'style': 'font-size:85%;' }, String(node.previous_ip)));
		} else if (node.online) {
			stabilityChildren.push(chordUi.badge(_('Stable'), 'green'));
		} else {
			stabilityChildren.push(chordUi.badge(_('Offline'), 'red'));
		}
		if (node.ip_changes)
			stabilityChildren.push(E('div', { 'class': 'chord-muted', 'style': 'font-size:85%;' },
				_('Changes') + ': ' + fmtNumber(node.ip_changes)));
		var stabilityCell = E('td', { 'style': 'white-space:nowrap;vertical-align:middle;' }, stabilityChildren);

		return E('tr', {}, [
			nameCell, providerCell, exitCell, typeCell, gradeCell, probeCell, latencyCell, stabilityCell
		]);
	},

	buildProbeCell: function(node) {
		if (!node.ai && !node.streaming)
			return E('span', { 'class': 'chord-muted' }, _('Disabled'));
		var children = [];
		if (node.ai) {
			var aiChips = [E('span', {
				'class': 'chord-muted',
				'style': 'display:inline-block;min-width:42px;font-size:85%;white-space:nowrap;'
			}, _('AI'))];
			Object.keys(node.ai).forEach(function(key) {
				aiChips.push(chordUi.badge(serviceLabel(key), node.ai[key] ? 'green' : 'gray'));
			});
			children.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px 5px;align-items:center;margin-bottom:4px;' }, aiChips));
		}
		if (node.streaming) {
			var streamChips = [E('span', {
				'class': 'chord-muted',
				'style': 'display:inline-block;min-width:42px;font-size:85%;white-space:nowrap;'
			}, _('Streaming'))];
			Object.keys(node.streaming).forEach(function(key) {
				streamChips.push(chordUi.badge(serviceLabel(key), node.streaming[key] ? 'green' : 'gray'));
			});
			children.push(E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px 5px;align-items:center;' }, streamChips));
		}
		return children.length ? E('div', {}, children) : E('span', { 'class': 'chord-muted' }, _('Disabled'));
	},

	buildAggPane: function() {
		var self = this;
		var state = this.state.agg;
		if (this._aggTimer) {
			clearTimeout(this._aggTimer);
			this._aggTimer = null;
		}

		var windowSel = selectInput([
			['all', _('All Time')],
			['1h', _('Last Hour')],
			['24h', _('Last 24 Hours')],
			['7d', _('Last 7 Days')]
		], state.window, chordUi.WIDTH.small, function(val) {
			state.window = val;
			state.page = 1;
			self.loadAgg(true);
		});

		var kindSel = selectInput([
			['hits', _('Proxy Hits')],
			['dns', _('DNS Queries')],
			['errs', _('Errors')]
		], state.kind, chordUi.WIDTH.small, function(val) {
			state.kind = val;
			state.page = 1;
			state.data = null;
			state.error = null;
			self.loadAgg(true);
		});

		var qInput = E('input', {
			'type': 'search',
			'class': 'cbi-input-text',
			'placeholder': _('Filter keys'),
			'style': 'width:100%;max-width:' + chordUi.WIDTH.medium + ';box-sizing:border-box;',
			'value': state.q || ''
		});
		qInput.addEventListener('input', function() {
			state.q = qInput.value;
			state.page = 1;
			if (self._aggTimer)
				clearTimeout(self._aggTimer);
			self._aggTimer = setTimeout(function() {
				self._aggTimer = null;
				self.loadAgg(false);
			}, 250);
		});

		var refreshBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.loadAgg(true); }
		}, _('Refresh'));

		var flushBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { return self.handleFlushAgg(); }
		}, _('Flush Now'));

		var clearBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() { return self.handleClearAgg(); }
		}, _('Clear Data'));

		var inlineBar = E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0;'
		}, [
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
				E('span', {}, _('Time window')), windowSel
			]),
			E('label', { 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
				E('span', {}, _('View')), kindSel
			]),
			qInput,
			refreshBtn,
			flushBtn,
			clearBtn
		]);

		this.monitorBarNode = E('div', { 'style': 'margin-bottom:6px;' });
		this.aggTableNode = E('div', { 'style': 'overflow-x:auto;' });

		this.updateMonitorBar();
		this.loadAgg(true);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Aggregated Analytics')),
			inlineBar,
			this.monitorBarNode,
			this.aggTableNode
		]);
	},

	updateMonitorBar: function() {
		var node = this.monitorBarNode;
		if (!node)
			return;
		clearNode(node);
		var st = this.status || normalizeStatus({});
		var children = [];
		children.push(E('span', {}, [
			_('Monitor') + ': ',
			chordUi.badge(st.monitor_running ? _('Running') : _('Stopped'),
				st.monitor_running ? 'green' : 'red')
		]));
		if (st.monitor_running && st.monitor_pid)
			children.push(E('span', { 'class': 'chord-muted' }, _('PID') + ' ' + st.monitor_pid));
		children.push(E('span', { 'class': 'chord-muted' },
			_('Updated') + ': ' + fmtTime(st.summary_timestamp || st.last_event)));

		node.appendChild(E('div', {
			'class': 'chord-muted',
			'style': 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:90%;'
		}, children));
	},

	loadAgg: function(showLoading) {
		var self = this;
		var state = this.state.agg;
		var node = this.aggTableNode;
		if (!node)
			return Promise.resolve();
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
			self.updateAggTable();
		}).catch(function(e) {
			if (req !== state._req)
				return;
			state.loading = false;
			state.error = errText(e);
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

		var tbody;
		if (state.loading && !state.data) {
			tbody = E('tr', {}, E('td', { 'colspan': '2', 'style': 'text-align:center;opacity:0.7;padding:16px;' },
				_('Loading...')));
		} else if (state.error && !state.data) {
			tbody = E('tr', {}, E('td', { 'colspan': '2', 'style': 'text-align:center;color:#b71c1c;padding:16px;' },
				_('Failed to load analytics:') + ' ' + state.error));
		} else {
			var data = state.data || { total: 0, page: state.page, page_size: state.pageSize, items: [] };
			if (!data.items.length) {
				tbody = E('tr', {}, E('td', { 'colspan': '2', 'style': 'text-align:center;opacity:0.7;padding:16px;' },
					_('No records.')));
			} else {
				tbody = data.items.map(function(item) {
					return E('tr', {}, [
						E('td', { 'style': 'word-break:break-all;' }, String(item.key == null ? '' : item.key)),
						E('td', { 'style': 'white-space:nowrap;' }, fmtNumber(item.count))
					]);
				});
			}
		}

		node.appendChild(E('table', { 'class': 'table cbi-section-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('Aggregation Entry')),
				E('th', {}, _('Count'))
			])),
			E('tbody', {}, tbody)
		]));

		var dataPager = state.data || { total: 0, page: state.page, page_size: state.pageSize, items: [] };
		if (state.error && state.data) {
			node.appendChild(E('div', { 'class': 'chord-muted' },
				_('Failed to refresh analytics:') + ' ' + state.error));
		}
		node.appendChild(chordUi.pager({
			page: dataPager.page || 1,
			pageSize: dataPager.page_size || state.pageSize,
			total: dataPager.total || 0,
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
				return self.loadAgg(true);
			});
		}).catch(function(e) {
			notify('error', _('Failed to clear analytics') + ': ' + errText(e));
		});
	},

	buildSettingsPane: function() {
		var self = this;
		var draft = readSettings();
		this.settingsDraft = draft;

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
		var skipInput = textInput('text', draft.skip_providers, chordUi.WIDTH.wide, function(v) {
			draft.skip_providers = v;
		}, _('Comma-separated provider names'));
		var probeStreaming = checkboxField(_('Probe AI and Streaming Reachability'), draft.probe_streaming, function(v) {
			draft.probe_streaming = v;
		});

		var auditSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Audit Settings')),
			fieldRow(_('Enable Scheduled Audit'), auditEnabled,
				_('Run the node purity audit automatically according to the schedule below.')),
			fieldRow(_('Schedule'), scheduleSel, _('Daily, weekly or hourly execution.')),
			fieldRow(_('Weekday'), weekdaySel, _('Used for weekly schedules.')),
			fieldRow(_('Hour'), hourInput, _('Hour of day (0-23).')),
			fieldRow(_('Minute'), minuteInput, _('Minute of hour (0-59).')),
			fieldRow(_('Workers'), workersInput, _('Parallel probe workers (1-32).')),
			fieldRow(_('Timeout (seconds)'), timeoutInput, _('Per-probe timeout (1-120 seconds).')),
			fieldRow(_('Minimum Purity Grade'), minGradeSel,
				_('Minimum grade used when counting pure nodes and building the pure provider.')),
			fieldRow(_('Skip Providers'), skipInput,
				_('Comma-separated provider names excluded from the audit.')),
			fieldRow(_('Probe AI and Streaming Reachability'), probeStreaming,
				_('Also probe AI and streaming service reachability through each node.'))
		]);

		var updatePure = checkboxField(_('Update Pure Provider Group'), draft.update_pure_group, function(v) {
			draft.update_pure_group = v;
		});
		var pureMinInput = textInput('number', draft.pure_min_nodes, chordUi.WIDTH.tiny, function(v) {
			draft.pure_min_nodes = v;
		}, '', 0, 1000);

		var highRiskSection = E('div', { 'class': 'cbi-section', 'style': 'margin-top:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('High-Risk Operation')),
			E('div', {
				'style': 'border:1px solid rgba(180,83,9,0.45);border-left:5px solid #b45309;background:rgba(180,83,9,0.12);border-radius:6px;padding:10px 12px;margin-bottom:10px;'
			}, [
				E('strong', {}, _('High-Risk Option')),
				E('div', { 'style': 'margin-top:3px;' },
					_('Disabled by default. When enabled, Update Pure Provider Group uses an independent YAML overlay injection (30-cleanip-pure.json) to add the Chord-Pure provider and group. It never modifies original subscription files.'))
			]),
			fieldRow(_('Update Pure Provider Group'), updatePure,
				_('Opt-in high-risk operation. Writes a qualified pure node provider and injects it only via an independent YAML overlay without touching original subscriptions.')),
			fieldRow(_('Pure Group Min Nodes'), pureMinInput,
				_('Minimum number of qualifying nodes required before updating the pure provider.'))
		]);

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

		var monitorSection = E('div', { 'class': 'cbi-section', 'style': 'margin-top:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Monitor & Aggregation Settings')),
			fieldRow(_('Enable Analytics Monitor'), monitorEnabled,
				_('Run the long-lived aggregator daemon that collects rule, DNS and dial-error statistics.')),
			fieldRow(_('Log Level'), logLevelSel, _('Monitor log verbosity.')),
			fieldRow(_('Persist Aggregated Data'), persistCb,
				_('Store aggregated counters on persistent storage.')),
			fieldRow(_('Flush Interval (seconds)'), flushInput,
				_('How often counters are flushed (5-86400 seconds).')),
			fieldRow(_('Persist Directory'), persistDirInput,
				_('Directory used when persistence is enabled.')),
			fieldRow(_('Controller API URL'), apiUrlInput,
				_('Local Concord controller API base URL.')),
			fieldRow(_('Helper API URL'), helperUrlInput,
				_('Local chord-helper API base URL.'))
		]);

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
		var tgTestBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleTestNotify('telegram', tgTestBtn); }
		}, _('Test Telegram'));

		var telegramSection = E('div', { 'class': 'cbi-section', 'style': 'margin-top:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('Telegram Notification')),
			fieldRow(_('Enable Telegram Summary'), tgEnabled,
				_('Send audit summaries to a Telegram chat.')),
			fieldRow(_('Bot Token'), tgTokenInput, _('Telegram bot API token.')),
			fieldRow(_('Chat ID'), tgChatInput, _('Target Telegram chat identifier.')),
			fieldRow(_('Proxy'), tgProxyInput, _('Optional proxy URL for Telegram requests.')),
			fieldRow(_('Test Telegram'), tgTestBtn,
				_('Uses saved settings. Click "Save & Apply" after editing fields above.'))
		]);

		var dtEnabled = checkboxField(_('Enable DingTalk Summary'), draft.dt_enabled, function(v) {
			draft.dt_enabled = v;
		});
		var dtWebhookInput = textInput('password', draft.dt_webhook_url, chordUi.WIDTH.wide, function(v) {
			draft.dt_webhook_url = v;
		}, _('Webhook URL'));
		var dtSecretInput = textInput('password', draft.dt_secret, chordUi.WIDTH.wide, function(v) {
			draft.dt_secret = v;
		}, _('Signing secret'));
		var dtProxyInput = textInput('text', draft.dt_proxy, chordUi.WIDTH.wide, function(v) {
			draft.dt_proxy = v;
		}, _('Optional proxy URL'));
		var dtDashboardInput = textInput('text', draft.dt_dashboard_url, chordUi.WIDTH.wide, function(v) {
			draft.dt_dashboard_url = v;
		}, 'http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip');
		var dtTriggerSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:' + chordUi.WIDTH.medium + ';box-sizing:border-box;'
		}, [
			E('option', { 'value': 'always', 'selected': (draft.dt_trigger_mode || 'always') === 'always' ? 'selected' : null }, _('Always (manual & scheduled)')),
			E('option', { 'value': 'on_warning', 'selected': draft.dt_trigger_mode === 'on_warning' ? 'selected' : null }, _('Warnings only (failed or C/D nodes)')),
			E('option', { 'value': 'scheduled_only', 'selected': draft.dt_trigger_mode === 'scheduled_only' ? 'selected' : null }, _('Scheduled audits only'))
		]);
		dtTriggerSel.addEventListener('change', function() {
			draft.dt_trigger_mode = dtTriggerSel.value;
		});

		var dtTestBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { return self.handleTestNotify('dingtalk', dtTestBtn); }
		}, _('Test DingTalk'));

		var dingtalkSection = E('div', { 'class': 'cbi-section', 'style': 'margin-top:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, _('DingTalk Notification')),
			fieldRow(_('Enable DingTalk Summary'), dtEnabled,
				_('Send audit summaries to a DingTalk custom robot webhook.')),
			fieldRow(_('Webhook URL'), dtWebhookInput,
				_('HTTPS webhook URL of the DingTalk custom robot.')),
			fieldRow(_('Signing Secret'), dtSecretInput,
				_('Optional SEC signing secret for HMAC-SHA256 verification.')),
			fieldRow(_('Proxy'), dtProxyInput,
				_('Optional proxy URL for DingTalk requests.')),
			fieldRow(_('Dashboard URL'), dtDashboardInput,
				_('Optional http:// or https:// page URL. When set, DingTalk sends an actionCard with a button linking to this page; otherwise it sends a markdown card.')),
			fieldRow(_('Trigger Mode'), dtTriggerSel,
				_('Choose whether to push after every audit, only when failed/C/D nodes exist, or only on scheduled runs.')),
			fieldRow(_('Test DingTalk'), dtTestBtn,
				_('Uses saved settings. Click "Save & Apply" after editing fields above.'))
		]);

		return E('div', {}, [
			auditSection,
			highRiskSection,
			monitorSection,
			telegramSection,
			dingtalkSection
		]);
	},

	handleTestNotify: function(channel, btn) {
		var label = channel === 'dingtalk' ? _('Test DingTalk') :
			(channel === 'telegram' ? _('Test Telegram') : _('Test Notification'));
		var okMsg = channel === 'dingtalk' ? _('DingTalk test notification sent') :
			(channel === 'telegram' ? _('Telegram test notification sent') : _('Test notification sent'));
		if (btn) {
			btn.disabled = true;
			btn.textContent = _('Testing...');
		}
		return safeRpc(callTestNotify(channel)).then(function(raw) {
			var res = unwrapResult(raw) || {};
			if (res.ok === false)
				throw new Error(res.error || _('Test notification failed'));
			notify('info', okMsg);
		}).catch(function(e) {
			notify('error', _('Test notification failed') + ': ' + errText(e));
		}).then(function() {
			if (btn) {
				btn.disabled = false;
				btn.textContent = label;
			}
		});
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
		d.flush_interval = clampNum(d.flush_interval, 1800, 5, 86400);
		if (['daily', 'weekly', 'hourly'].indexOf(d.schedule) < 0)
			d.schedule = 'weekly';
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

		var dtWebhook = trim(d.dt_webhook_url || '');
		if (dtWebhook && (/[\r\n\0]/.test(dtWebhook) || !/^https:\/\//i.test(dtWebhook))) {
			notify('error', _('DingTalk webhook URL must use HTTPS without control characters.'));
			return Promise.resolve();
		}
		var dtSecret = trim(d.dt_secret || '');
		if (dtSecret && /[\r\n\0]/.test(dtSecret)) {
			notify('error', _('DingTalk signing secret contains invalid control characters.'));
			return Promise.resolve();
		}
		var dtProxy = trim(d.dt_proxy || '');
		if (dtProxy && /[\r\n\0]/.test(dtProxy)) {
			notify('error', _('DingTalk proxy URL contains invalid control characters.'));
			return Promise.resolve();
		}
		var dtDashboardUrl = trim(d.dt_dashboard_url || '');
		if (dtDashboardUrl && (/[\r\n\0]/.test(dtDashboardUrl) || !/^https?:\/\//i.test(dtDashboardUrl))) {
			notify('error', _('DingTalk dashboard URL must use http:// or https:// without control characters.'));
			return Promise.resolve();
		}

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
		uci.set('chord_cleanip', 'audit', 'dt_enabled', d.dt_enabled ? '1' : '0');
		uci.set('chord_cleanip', 'audit', 'dt_webhook_url', dtWebhook);
		uci.set('chord_cleanip', 'audit', 'dt_secret', dtSecret);
		uci.set('chord_cleanip', 'audit', 'dt_proxy', dtProxy);
		uci.set('chord_cleanip', 'audit', 'dt_dashboard_url', dtDashboardUrl);
		uci.set('chord_cleanip', 'audit', 'dt_trigger_mode', d.dt_trigger_mode || 'always');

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
			self.settings = readSettings();
			self.updateAuditBanner();
			notify('info', _('Settings saved and applied'));
			return self.refreshStatus();
		}).catch(function(e) {
			notify('error', _('Failed to save settings') + ': ' + errText(e));
		});
	},

	handleSaveApply: function() {
		return this.saveSettings();
	},
	handleSave: null,
	handleReset: null
});
