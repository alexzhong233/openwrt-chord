'use strict';

'require view';
'require ui';
'require rpc';
'require uci';
'require chord.ui as chordUI';

var callPreviewDns = rpc.declare({
	object: 'luci.chord',
	method: 'preview_dns',
});

var callImportAutoDns = rpc.declare({
	object: 'luci.chord',
	method: 'import_auto_dns',
	params: ['profile', 'overwrite', 'reset']
});

var callListGroups = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
	params: ['profile']
});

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

function notify(type, message, opts) {
	var t = type || 'info';
	if (typeof chordUI !== 'undefined' && chordUI && typeof chordUI.notify === 'function')
		return chordUI.notify(t, message, opts);
	if (typeof ui.addTimeLimitedNotification === 'function')
		return ui.addTimeLimitedNotification(null, E('p', {}, message), (t === 'error' ? 8000 : 4000), t);
	return ui.addNotification(null, E('p', {}, message), t);
}

function notifyError(e) {
	notify('error', _('Operation failed: ') + errText(e));
}

function clearNode(node) {
	if (!node)
		return;
	while (node.firstChild)
		node.removeChild(node.firstChild);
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
		return v.map(function(x) { return trim(x); }).filter(function(x) { return x.length > 0; });
	var s = trim(v);
	if (s.charAt(0) === '[') {
		try {
			var parsed = JSON.parse(s);
			if (Array.isArray(parsed))
				return parsed.map(function(x) { return trim(x); }).filter(function(x) { return x.length > 0; });
		} catch (e) {}
	}
	return s.split(/\r?\n/).map(trim).filter(function(x) { return x.length > 0; });
}

function listToText(v) {
	return toList(v).join('\n');
}

function policyObjectToText(obj) {
	return Object.keys(obj).map(function(k) {
		var v = obj[k];
		if (typeof v === 'string')
			return k + ' = ' + v;
		return k + ' = ' + JSON.stringify(v);
	}).join('\n');
}

function policyToText(raw) {
	if (raw == null || raw === '')
		return '';
	if (Array.isArray(raw))
		return raw.map(function(item) { return trim(item); }).filter(function(x) { return x.length > 0; }).join('\n');
	if (typeof raw === 'object')
		return policyObjectToText(raw);
	var s = trim(raw);
	if (s.charAt(0) === '{') {
		try {
			var parsed = JSON.parse(s);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
				return policyObjectToText(parsed);
		} catch (e) {}
	}
	return s;
}

function policyLines(text) {
	return String(text == null ? '' : text).split(/\r?\n/)
		.map(trim)
		.filter(function(line) { return line.length > 0 && line.charAt(0) !== '#'; });
}

function normalizeEnhanced(v) {
	var s = trim(v).toLowerCase();
	if (s === 'redir-host' || s === 'real-ip' || s === 'real_ip')
		return 'redir-host';
	return 'fake-ip';
}

function readDnsState() {
	var mode = trim(uci.get('chord', 'dns', 'mode')) || 'managed';
	if (mode !== 'passthrough')
		mode = 'managed';

	var ruleMode = trim(uci.get('chord', 'dns', 'rule_mode')) || 'auto';
	if (ruleMode !== 'manual')
		ruleMode = 'auto';

	var manualDirty = trim(uci.get('chord', 'dns', 'manual_dirty')) === '1' ? '1' : '0';
	if (manualDirty === '1')
		ruleMode = 'manual';

	var accessMode = trim(uci.get('chord', 'dns', 'access_mode')) || 'dnat';
	if (accessMode !== 'exclusive_53')
		accessMode = 'dnat';

	return {
		mode: mode,
		enhanced_mode: normalizeEnhanced(uci.get('chord', 'dns', 'enhanced_mode') || 'fake-ip'),
		rule_mode: ruleMode,
		manual_dirty: manualDirty,
		access_mode: accessMode,
		tap_port: trim(uci.get('chord', 'dns', 'tap_port')) || '1053',
		core_dns_port: trim(uci.get('chord', 'dns', 'core_dns_port')) || '1054',
		dnsmasq_backup_port: trim(uci.get('chord', 'dns', 'dnsmasq_backup_port')) || '5354',
		fake_ip_range: trim(uci.get('chord', 'dns', 'fake_ip_range')) || '198.18.0.1/16',
		ipv6_dns: toBool(uci.get('chord', 'dns', 'ipv6_dns'), true),
		auto_isp_dns: toBool(uci.get('chord', 'dns', 'auto_isp_dns'), true),
		direct_dns_text: listToText(uci.get('chord', 'dns', 'direct_dns')),
		proxy_dns_text: listToText(uci.get('chord', 'dns', 'proxy_dns')),
		real_ip_proxy_mode: trim(uci.get('chord', 'dns', 'real_ip_proxy_mode')) === 'respect_rules' ? 'respect_rules' : 'group_suffix',
		default_proxy_group: trim(uci.get('chord', 'dns', 'default_proxy_group')),
		local_domain: trim(uci.get('chord', 'dns', 'local_domain')) || 'lan',
		fake_ip_filter_text: listToText(uci.get('chord', 'dns', 'fake_ip_filter')),
		nameserver_policy_text: policyToText(uci.get('chord', 'dns', 'nameserver_policy')),
		groups: [],
		match_target: ''
	};
}

function loadStateWithGroups() {
	var state = readDnsState();
	var profile = trim(uci.get('chord', 'global', 'profile'));
	return (profile ? callListGroups(profile) : callListGroups()).then(function(raw) {
		var res = unwrapResult(raw);
		if (res && res.ok === false)
			return state;
		res = res || {};
		state.groups = Array.isArray(res.groups) ? res.groups.map(function(g) {
			return trim(g);
		}).filter(function(g) { return g.length > 0; }) : [];
		state.match_target = trim(res.match_target);
		return state;
	}).catch(function() {
		return state;
	});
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

function confirmModal(title, message, okLabel, okClass, onOk) {
	var buttons = [];

	buttons.push(E('button', {
		'class': 'btn',
		'click': function() { ui.hideModal(); }
	}, _('Cancel')));

	var okBtn = E('button', {
		'class': 'btn cbi-button ' + (okClass || 'cbi-button-apply'),
		'click': function() {
			okBtn.disabled = true;
			ui.hideModal();
			Promise.resolve().then(onOk).catch(notifyError);
		}
	}, okLabel || _('OK'));

	buttons.push(okBtn);

	ui.showModal(title, [
		E('p', {}, message),
		E('div', { 'class': 'right', 'style': 'margin-top: 1em' }, buttons)
	]);
}

function validPort(v) {
	var s = trim(v);
	if (!/^\d+$/.test(s))
		return false;
	var n = parseInt(s, 10);
	return n >= 1 && n <= 65535;
}

function applyWidth(el, maxWidth) {
	el.style.width = '100%';
	el.style.maxWidth = maxWidth || '260px';
	el.style.boxSizing = 'border-box';
	return el;
}

function policyValueText(v) {
	if (Array.isArray(v))
		return v.join(', ');
	if (v && typeof v === 'object')
		return JSON.stringify(v);
	return String(v == null ? '' : v);
}

function buildPreviewRows(preview) {
	var rows = [];
	var fakeFilter = Array.isArray(preview.fake_ip_filter) ? preview.fake_ip_filter : [];
	fakeFilter.forEach(function(rule) {
		var text = String(rule == null ? '' : rule);
		var idx = text.lastIndexOf(',');
		var pattern = text;
		var target = '—';
		if (idx > 0) {
			pattern = trim(text.substring(0, idx));
			target = trim(text.substring(idx + 1)) || '—';
		}
		rows.push({
			kind: _('Fake-IP Filter'),
			pattern: pattern,
			target: target
		});
	});
	var policy = preview.nameserver_policy;
	if (policy && typeof policy === 'object' && !Array.isArray(policy)) {
		Object.keys(policy).forEach(function(key) {
			rows.push({
				kind: _('nameserver-policy'),
				pattern: key,
				target: policyValueText(policy[key])
			});
		});
	}
	return rows;
}

return view.extend({
	load: function() {
		return uci.load('chord').then(function() {
			return loadStateWithGroups();
		});
	},

	ensurePreviewState: function() {
		if (!this.previewState) {
			this.previewState = {
				loaded: false,
				loading: false,
				error: null,
				rows: [],
				default_group: '',
				isp_dns: [],
				warnings: [],
				yaml: '',
				page: 1,
				pageSize: 25,
				open: false
			};
		}
		return this.previewState;
	},

	buildSelect: function(key, options, onAfterChange, maxWidth) {
		var self = this;
		var sel = applyWidth(E('select', { 'class': 'cbi-input-select' }), maxWidth || '260px');
		options.forEach(function(opt) {
			var o = E('option', { 'value': opt[0] }, opt[1]);
			if (String(self.state[key]) === String(opt[0]))
				o.selected = true;
			sel.appendChild(o);
		});
		sel.addEventListener('change', function() {
			self.state[key] = sel.value;
			if (typeof onAfterChange === 'function')
				onAfterChange.call(self);
		});
		return sel;
	},

	buildInput: function(key, maxWidth) {
		var self = this;
		var input = applyWidth(E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': self.state[key] || ''
		}), maxWidth || '260px');
		input.addEventListener('input', function() { self.state[key] = input.value; });
		input.addEventListener('change', function() { self.state[key] = input.value; });
		return input;
	},

	buildTextarea: function(key, rows, maxWidth) {
		var self = this;
		var ta = applyWidth(E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': String(rows || 4),
			'spellcheck': 'false'
		}, self.state[key] || ''), maxWidth || chordUI.WIDTH.TEXTAREA);
		ta.style.fontFamily = 'monospace';
		ta.addEventListener('input', function() { self.state[key] = ta.value; });
		ta.addEventListener('change', function() { self.state[key] = ta.value; });
		return ta;
	},

	buildCheckbox: function(key, label) {
		var self = this;
		var cb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		cb.checked = !!self.state[key];
		cb.addEventListener('change', function() { self.state[key] = cb.checked; });
		return E('label', { 'style': 'display: inline-flex; align-items: center; gap: 6px;' }, [cb, ' ', label]);
	},

	isLocked: function() {
		return this.state.rule_mode === 'manual' || this.state.manual_dirty === '1';
	},

	rerender: function() {
		if (!this.root)
			return;
		while (this.root.firstChild)
			this.root.removeChild(this.root.firstChild);
		this.root.appendChild(this.buildContent());
	},

	reloadStateAndRender: function() {
		var self = this;
		if (typeof uci.unload === 'function')
			uci.unload('chord');
		return uci.load('chord').then(function() {
			return loadStateWithGroups();
		}).then(function(state) {
			self.state = state;
			self.previewState = null;
			self.rerender();
		});
	},

	saveSettings: function(opts) {
		opts = opts || {};
		var s = this.state;
		var unlock = !!opts.unlock;
		var manual = unlock ? false : (s.rule_mode === 'manual' || s.manual_dirty === '1');
		var isExclusive = (s.access_mode === 'exclusive_53');

		if (!validPort(s.core_dns_port) ||
		    (!isExclusive && !validPort(s.tap_port)) ||
		    (isExclusive && !validPort(s.dnsmasq_backup_port)))
			return Promise.reject(new Error(_('Ports must be integers between 1 and 65535.')));

		if (s.mode === 'managed' && s.enhanced_mode === 'fake-ip' && !trim(s.fake_ip_range))
			return Promise.reject(new Error(_('Fake-IP range cannot be empty.')));

		var policy = [];
		if (manual) {
			policy = policyLines(s.nameserver_policy_text);
			for (var i = 0; i < policy.length; i++) {
				var line = policy[i];
				if (line.indexOf('=') <= 0 && line.indexOf(': ') <= 0)
					return Promise.reject(new Error(_('Each nameserver-policy line must use the "key = value" format.')));
			}
		}

		uci.set('chord', 'dns', 'mode', s.mode);
		uci.set('chord', 'dns', 'enhanced_mode', s.enhanced_mode);
		uci.set('chord', 'dns', 'access_mode', s.access_mode);
		uci.set('chord', 'dns', 'tap_port', trim(s.tap_port));
		uci.set('chord', 'dns', 'core_dns_port', trim(s.core_dns_port));
		uci.set('chord', 'dns', 'dnsmasq_backup_port', trim(s.dnsmasq_backup_port));
		uci.set('chord', 'dns', 'fake_ip_range', trim(s.fake_ip_range));
		uci.set('chord', 'dns', 'ipv6_dns', s.ipv6_dns ? '1' : '0');
		uci.set('chord', 'dns', 'auto_isp_dns', s.auto_isp_dns ? '1' : '0');
		uci.set('chord', 'dns', 'direct_dns', toList(s.direct_dns_text));
		uci.set('chord', 'dns', 'proxy_dns', toList(s.proxy_dns_text));
		uci.set('chord', 'dns', 'real_ip_proxy_mode', s.real_ip_proxy_mode);
		uci.set('chord', 'dns', 'default_proxy_group', trim(s.default_proxy_group));
		uci.set('chord', 'dns', 'local_domain', trim(s.local_domain));
		uci.set('chord', 'dns', 'rule_mode', manual ? 'manual' : 'auto');
		uci.set('chord', 'dns', 'manual_dirty', manual ? '1' : '0');

		if (manual) {
			uci.set('chord', 'dns', 'fake_ip_filter', toList(s.fake_ip_filter_text));
			uci.set('chord', 'dns', 'nameserver_policy', policy);
		} else if (opts.clearManual) {
			uci.set('chord', 'dns', 'fake_ip_filter', '');
			uci.set('chord', 'dns', 'nameserver_policy', '');
		}

		return uci.save().then(function() {
			if (unlock) {
				s.rule_mode = 'auto';
				s.manual_dirty = '0';
			}
		});
	},

	renderPreviewPanel: function() {
		var self = this;
		var st = this.ensurePreviewState();
		if (!this.previewContentHost)
			return;

		if (this.previewDetails)
			this.previewDetails.open = !!st.open;

		clearNode(this.previewContentHost);

		if (st.loading) {
			this.previewContentHost.appendChild(E('div', { 'style': 'margin:8px 0; opacity:0.75;' }, _('Loading DNS preview...')));
			return;
		}

		if (st.error) {
			this.previewContentHost.appendChild(E('div', {
				'style': 'margin:8px 0; padding:8px 12px; border-left:4px solid #d9534f;'
			}, [
				E('span', {}, _('Preview failed: ') + st.error),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding:2px 8px;',
					'click': function() { self.showPreview(); }
				}, _('Retry'))
			]));
			return;
		}

		if (!st.loaded) {
			this.previewContentHost.appendChild(E('div', { 'style': 'margin:8px 0; opacity:0.75;' },
				_('Click "Preview DNS Compile" to load the paged resolution preview.')));
			return;
		}

		var meta = E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0;'
		}, [
			E('span', {}, _('Default proxy group: ') + (st.default_group || _('Not determined'))),
			E('span', {}, _('Auto-detected ISP DNS: ') + (st.isp_dns.length ? st.isp_dns.join(', ') : _('None')))
		]);
		this.previewContentHost.appendChild(meta);

		if (st.warnings.length) {
			this.previewContentHost.appendChild(E('div', {
				'style': 'margin:8px 0; padding:8px 12px; border-left:4px solid #e6a23c;'
			}, [
				E('strong', {}, _('Compile warnings')),
				E('ul', { 'style': 'margin:4px 0 0 1.2em; padding:0;' },
					st.warnings.map(function(w) { return E('li', {}, String(w)); }))
			]));
		}

		var pageSize = st.pageSize || 25;
		var total = st.rows.length;
		var pageCount = Math.max(1, Math.ceil(total / pageSize));
		if (st.page > pageCount)
			st.page = pageCount;
		if (st.page < 1)
			st.page = 1;

		var start = (st.page - 1) * pageSize;
		var pageRows = st.rows.slice(start, start + pageSize);
		var tbody = E('tbody');
		if (!pageRows.length) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '3', 'style': 'text-align:center; opacity:0.7; padding:12px;' },
					_('No DNS resolution rules.'))
			]));
		} else {
			pageRows.forEach(function(row) {
				tbody.appendChild(E('tr', {}, [
					E('td', { 'style': 'white-space:nowrap;' }, row.kind),
					E('td', { 'style': 'font-family:monospace; word-break:break-all;' }, row.pattern),
					E('td', { 'style': 'font-family:monospace; word-break:break-all;' }, row.target)
				]));
			});
		}

		this.previewContentHost.appendChild(E('div', { 'style': 'overflow-x:auto; margin-top:6px;' },
			E('table', { 'class': 'table chord-compact-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Type')),
					E('th', {}, _('Pattern')),
					E('th', {}, _('Target / Upstream'))
				])),
				tbody
			])
		));

		this.previewContentHost.appendChild(chordUI.pager(
			total, st.page, pageSize,
			function(p) {
				st.page = p;
				self.renderPreviewPanel();
			},
			function(size) {
				st.pageSize = size;
				st.page = 1;
				self.renderPreviewPanel();
			}
		));

		this.previewContentHost.appendChild(E('details', { 'style': 'margin-top:10px;' }, [
			E('summary', { 'style': 'cursor:pointer; font-weight:600;' }, _('Compiled DNS YAML')),
			E('pre', {
				'style': 'max-height:300px; overflow:auto; padding:8px; border:1px solid rgba(128,128,128,0.35); border-radius:4px; font-size:12px; white-space:pre;'
			}, st.yaml || _('(empty)'))
		]));
	},

	showPreview: function() {
		var self = this;
		var st = this.ensurePreviewState();
		if (st.loading)
			return Promise.resolve();

		st.loading = true;
		st.error = null;
		st.open = true;
		this.renderPreviewPanel();

		return callPreviewDns().then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Preview failed'));

			var preview = (res && res.preview && typeof res.preview === 'object') ? res.preview : (res || {});
			st.warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
			st.default_group = trim(preview.default_proxy_group);
			st.isp_dns = Array.isArray(preview.isp_dns) ? preview.isp_dns : [];
			st.yaml = typeof preview.dns_yaml === 'string' ? preview.dns_yaml : '';
			st.rows = buildPreviewRows(preview);
			st.page = 1;
			st.loaded = true;
			st.loading = false;
			self.renderPreviewPanel();
		}).catch(function(e) {
			st.error = errText(e);
			st.loading = false;
			st.loaded = false;
			self.renderPreviewPanel();
		});
	},

	requestImportAuto: function() {
		var self = this;
		var locked = this.isLocked();
		var message = locked
			? _('Manual DNS is currently locked (manual_dirty=1). Importing auto-derived results will overwrite the manual DNS fields and unlock them. Continue?')
			: _('This will write auto-derived results to the UCI manual DNS fields (fake_ip_filter, nameserver_policy, etc.). Continue?');

		confirmModal(_('Import Auto-Derived Results'), message, _('Import'), 'cbi-button-apply', function() {
			return self.doImportAuto(false);
		});
	},

	requestReset: function() {
		var self = this;
		confirmModal(
			_('Reset to Auto'),
			_('This will clear the manual lock and manual DNS fields, and re-import auto-derived results. Continue?'),
			_('Reset'),
			'cbi-button-reset',
			function() { return self.doImportAuto(true); }
		);
	},

	doImportAuto: function(clearManual) {
		var self = this;
		if (clearManual) {
			this.state.fake_ip_filter_text = '';
			this.state.nameserver_policy_text = '';
		}
		var profile = trim(uci.get('chord', 'global', 'profile'));
		return this.saveSettings({ unlock: true, clearManual: !!clearManual }).then(function() {
			if (clearManual)
				return callImportAutoDns(profile, false, true);
			return callImportAutoDns(profile, true, false);
		}).then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Import failed'));
			return self.reloadStateAndRender().then(function() {
				var msg = _('Auto-derived DNS results imported.');
				var warnings = (res && Array.isArray(res.warnings)) ? res.warnings : [];
				if (warnings.length) {
					notify('warning', msg + ' ' + _('Warning: ') + warnings.join(_('; ')));
				} else {
					notify('success', msg);
				}
			});
		}).catch(notifyError);
	},

	buildWorkingModeSection: function() {
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('DNS Working Mode')),
			fieldRow(
				_('DNS Mode'),
				_('Managed Smart DNS automatically splits domestic and overseas DNS, applies Fake-IP rules, and respects overrides. Passthrough leaves the profile DNS section unchanged.'),
				this.buildSelect('mode', [
					['managed', _('Managed Smart DNS (recommended)')],
					['passthrough', _('Passthrough (keep profile DNS unchanged)')]
				], null, chordUI.WIDTH.MEDIUM)
			)
		]);
	},

	buildUpstreamSection: function() {
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Upstream DNS')),
			fieldRow(
				_('Direct Upstream DNS (domestic & LAN)'),
				_('One upstream per line. Used for domestic sites, LAN names, and direct rules. System ISP DNS takes precedence when automatic ISP DNS detection is enabled.'),
				this.buildTextarea('direct_dns_text', 4, chordUI.WIDTH.TEXTAREA)
			),
			fieldRow(
				_('Proxy Upstream DNS (overseas)'),
				_('One upstream per line. Used for overseas and proxied domains to avoid DNS leaks.'),
				this.buildTextarea('proxy_dns_text', 4, chordUI.WIDTH.TEXTAREA)
			),
			fieldRow(
				_('ISP DNS Detection'),
				_('When enabled, the direct DNS axis reads the router upstream DNS from /tmp/resolv.conf.d/resolv.conf.auto first and falls back to the Direct Upstream DNS below.'),
				this.buildCheckbox('auto_isp_dns', _('Auto-read ISP DNS from the router'))
			),
			fieldRow(
				_('IPv6 DNS'),
				_('Allow IPv6 upstream DNS resolution.'),
				this.buildCheckbox('ipv6_dns', _('Enable IPv6 DNS'))
			),
			fieldRow(
				_('Local Domain Suffix'),
				_('Local and LAN domains are always resolved by the direct DNS axis.'),
				this.buildInput('local_domain', '260px')
			)
		]);
	},

	buildAccessModeSection: function() {
		var self = this;
		var isExclusive = (this.state.access_mode === 'exclusive_53');

		var notice = isExclusive
			? E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c;'
			}, _('Exclusive :53 Mode: Chord listens on port 53 directly and dnsmasq moves to the backup port. The real client IP is preserved, so Adblock logs still show each client device.'))
			: E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, _('DNAT Mode: dnsmasq keeps port 53 for DHCP and local names, and the firewall DNATs LAN port 53 queries directly to the Chord DNS Tap port. The real client IP is preserved, so Adblock logs still show each client device.'));

		var rows = [
			fieldRow(
				_('Access Mode'),
				_('Choose how LAN DNS traffic reaches Chord. Both modes preserve the real client IP and device visibility in Adblock logs. DNAT works alongside dnsmasq on port 53; Exclusive :53 lets Chord listen on port 53 directly.'),
				this.buildSelect('access_mode', [
					['dnat', _('DNAT Mode (recommended, dnsmasq keeps port 53)')],
					['exclusive_53', _('Exclusive :53 Mode (Chord listens on port 53 directly)')]
				], function() { this.rerender(); }, chordUI.WIDTH.MEDIUM)
			),
			notice
		];

		rows.push(fieldRow(
			_('Core DNS Port'),
			_('DNS port listened on by the Concord core in both DNAT and Exclusive :53 modes.'),
			this.buildInput('core_dns_port', chordUI.WIDTH.PORT)
		));

		if (!isExclusive) {
			rows.push(fieldRow(
				_('DNS Tap Port (DNAT mode only)'),
				_('Receives redirected LAN DNS requests in DNAT mode.'),
				this.buildInput('tap_port', chordUI.WIDTH.PORT)
			));
		}

		if (isExclusive) {
			rows.push(fieldRow(
				_('dnsmasq Backup Port (Exclusive :53 only)'),
				_('Port dnsmasq moves to when Chord takes over port 53.'),
				this.buildInput('dnsmasq_backup_port', chordUI.WIDTH.PORT)
			));
		}

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Access Mode & Ports'))
		].concat(rows));
	},

	buildResolutionSection: function() {
		var isFakeIp = (this.state.enhanced_mode === 'fake-ip');
		var isRealIp = (this.state.enhanced_mode === 'redir-host');
		var rows = [
			fieldRow(
				_('Resolution Mode'),
				_('Fake-IP returns synthetic addresses for proxied domains except filter matches. Real-IP returns real addresses and lets routing rules choose where traffic goes.'),
				this.buildSelect('enhanced_mode', [
					['fake-ip', _('Fake-IP (synthetic address for proxied domains)')],
					['redir-host', _('Real-IP (real address, route by rules)')]
				], function() { this.rerender(); }, '260px')
			)
		];

		if (isFakeIp) {
			rows.push(fieldRow(
				_('Fake-IP Range'),
				_('Address range used for synthetic Fake-IP answers, for example 198.18.0.1/16.'),
				this.buildInput('fake_ip_range', '260px')
			));
		}

		if (isRealIp) {
			rows.push(fieldRow(
				_('Overseas Real-IP DNS routing mode'),
				_('In Real-IP mode, "Append proxy group suffix" adds #<default proxy group> to proxy DNS upstreams. "Follow routing rules" enables respect-rules so DNS queries use the routing rules.'),
				this.buildSelect('real_ip_proxy_mode', [
					['group_suffix', _('Append proxy group suffix (group_suffix)')],
					['respect_rules', _('Follow routing rules (respect_rules)')]
				], null, '300px')
			));
		}

		rows.push(fieldRow(
			_('Default Proxy Group'),
			_('Used for Real-IP DNS binding and proxy override fallback. Choose Auto to fall back to the profile MATCH target group.'),
			this.buildDefaultGroupSelect()
		));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Resolution Mode'))
		].concat(rows));
	},

	buildDefaultGroupSelect: function() {
		var groups = Array.isArray(this.state.groups) ? this.state.groups : [];
		var current = trim(this.state.default_proxy_group);
		var options = [['', _('Auto (profile fallback group)')]];
		groups.forEach(function(g) {
			options.push([g, g]);
		});
		if (current && groups.indexOf(current) < 0)
			options.push([current, current]);
		return this.buildSelect('default_proxy_group', options, null, '300px');
	},

	buildConfigTab: function() {
		return E('div', {}, [
			this.buildAccessModeSection(),
			this.buildWorkingModeSection(),
			this.buildUpstreamSection()
		]);
	},

	buildManualSection: function() {
		var self = this;
		var locked = this.isLocked();
		var manualChildren = [];

		if (locked) {
			manualChildren.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;'
			}, [
				E('div', { 'style': 'flex: 1 1 320px;' }, [
					E('strong', {}, _('Manual DNS is locked (manual_dirty=1)')),
					E('div', {}, _('Auto-derived results will not overwrite manual DNS fields. To apply auto-derivation, click "Reset to Auto" or "Import Auto-Derived Results".'))
				]),
				E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': function() { self.requestReset(); }
				}, _('Reset to Auto'))
			]));
		} else {
			manualChildren.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, _('Currently in Auto mode (manual_dirty=0): DNS rules are generated from the profile, top overrides, and adblock rules at compile time.')));
		}

		manualChildren.push(
			fieldRow(
				_('Rule Axis'),
				_('Auto generates DNS rules from the profile, overrides, and adblock on every compile. Manual locks and uses the Fake-IP filter and nameserver-policy fields below.'),
				this.buildSelect('rule_mode', [
					['auto', _('Auto (recommended)')],
					['manual', _('Manual (custom rules)')]
				], function() {
					if (this.state.rule_mode === 'manual')
						this.state.manual_dirty = '1';
					else
						this.state.manual_dirty = '0';
					this.rerender();
				}, '260px')
			),
			fieldRow(
				_('Manual Fake-IP Filter (fake-ip-filter)'),
				_('Active in Manual mode. One fake-ip-filter rule per line in priority order: Allow, Direct, Proxy, Block/Adblock, local and direct rules, then MATCH,fake-ip.'),
				this.buildTextarea('fake_ip_filter_text', 6, chordUI.WIDTH.TEXTAREA)
			),
			fieldRow(
				_('Manual nameserver-policy'),
				_('Active in Manual mode. One "key = value" per line. Explicit domain keys take precedence over rule-set keys and are useful for Allow exceptions.'),
				this.buildTextarea('nameserver_policy_text', 6, chordUI.WIDTH.TEXTAREA)
			)
		);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Rule Axis and Manual Rules'))
		].concat(manualChildren));
	},

	buildPreviewSection: function() {
		var self = this;
		var st = this.ensurePreviewState();

		this.previewContentHost = E('div', {});
		this.previewDetails = E('details', {
			'style': 'margin-top: 10px;'
		}, [
			E('summary', { 'style': 'cursor:pointer; font-weight:600;' }, _('DNS Resolution Preview')),
			this.previewContentHost
		]);
		this.previewDetails.addEventListener('toggle', function() {
			st.open = !!self.previewDetails.open;
		});
		this.previewDetails.open = !!st.open;

		var section = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('DNS Resolution Preview and Auto-Derivation')),
			E('p', { 'class': 'cbi-value-description' },
				_('"Preview DNS Compile" calls chord-helper preview-dns and shows a collapsible, paged preview of generated filter rules, nameserver-policy, and DNS YAML. "Import Auto-Derived Results" writes derived results into UCI manual fields.')),
			E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px;' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function() { self.showPreview(); }
				}, _('Preview DNS Compile')),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': function() { self.requestImportAuto(); }
				}, _('Import Auto-Derived Results')),
				E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': function() { self.requestReset(); }
				}, _('Reset to Auto'))
			]),
			this.previewDetails
		]);

		this.renderPreviewPanel();
		return section;
	},

	buildRulesTab: function() {
		return E('div', {}, [
			this.buildResolutionSection(),
			this.buildManualSection(),
			this.buildPreviewSection()
		]);
	},

	buildContent: function() {
		var self = this;

		chordUI.ensureStyles();
		if (!this.activeTab)
			this.activeTab = 'config';

		var tabsEl = chordUI.tabs([
			{ key: 'config', label: _('DNS Configuration'), content: this.buildConfigTab() },
			{ key: 'rules', label: _('Resolution Rules'), content: this.buildRulesTab() }
		], this.activeTab, function(key) {
			self.activeTab = key;
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord DNS Settings')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Configure plain-language Dual-Axis DNS, upstream servers, DNS access mode and ports, then manage Auto or Manual resolution rules and preview the resolved result. Save & Apply recompiles and validates the configuration.')),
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
		this.state = data || readDnsState();
		this.ensurePreviewState();
		this.root = E('div', { 'class': 'chord-dns-view' });
		this.root.appendChild(this.buildContent());
		return this.root;
	},

	handleSave: function() {
		var self = this;
		return this.saveSettings().then(function() {
			return self.reloadStateAndRender();
		}).then(function() {
			notify('info', _('DNS settings saved.'));
		}).catch(notifyError);
	},

	handleSaveApply: function(ev, mode) {
		var self = this;
		return this.saveSettings().then(function() {
			return ui.changes.apply(mode == '0');
		}).catch(function(e) {
			notifyError(e);
			return Promise.resolve();
		});
	},

	handleReset: function() {
		var self = this;
		return this.reloadStateAndRender().then(function() {
			notify('info', _('Restored to the saved configuration.'));
		}).catch(notifyError);
	}
});
