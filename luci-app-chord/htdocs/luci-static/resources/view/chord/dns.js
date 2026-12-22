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

function notifyError(e) {
	ui.addNotification(null, E('p', {}, _('Operation failed: ') + errText(e)), 'error');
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
		return 'real-ip';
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
		nameserver_policy_text: policyToText(uci.get('chord', 'dns', 'nameserver_policy'))
	};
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

return view.extend({
	load: function() {
		return uci.load('chord').then(function() {
			return readDnsState();
		});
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
			self.state = readDnsState();
			self.rerender();
		});
	},

	saveSettings: function(opts) {
		opts = opts || {};
		var s = this.state;
		var unlock = !!opts.unlock;
		var manual = unlock ? false : (s.rule_mode === 'manual' || s.manual_dirty === '1');

		if (!validPort(s.tap_port) || !validPort(s.core_dns_port) || !validPort(s.dnsmasq_backup_port))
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

	showPreview: function() {
		callPreviewDns().then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Preview failed'));

			var preview = (res && res.preview && typeof res.preview === 'object') ? res.preview : (res || {});
			var warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
			var fakeFilter = Array.isArray(preview.fake_ip_filter) ? preview.fake_ip_filter : [];
			var policy = preview.nameserver_policy;
			var policyKeys = (policy && typeof policy === 'object') ? Object.keys(policy) : [];
			var ispDns = Array.isArray(preview.isp_dns) ? preview.isp_dns : [];
			var yaml = typeof preview.dns_yaml === 'string' ? preview.dns_yaml : '';

			var nodes = [];

			nodes.push(E('div', { 'class': 'cbi-value' }, [
				E('div', {}, [
					E('strong', {}, _('Default proxy group: ')),
					' ',
					E('code', {}, preview.default_proxy_group || _('Not determined'))
				]),
				E('div', {}, [
					E('strong', {}, _('Auto-detected ISP DNS: ')),
					' ',
					E('code', {}, ispDns.length ? ispDns.join(', ') : _('None'))
				])
			]));

			if (warnings.length) {
				nodes.push(E('div', {
					'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c;'
				}, [
					E('strong', {}, _('Compile warnings')),
					E('ul', { 'style': 'margin: 4px 0 0 1.2em; padding: 0;' },
						warnings.map(function(w) { return E('li', {}, String(w)); }))
				]));
			}

			nodes.push(E('h4', {}, _('Fake-IP filter order (fake-ip-filter)')));
			if (fakeFilter.length) {
				nodes.push(E('ol', { 'style': 'margin: 0 0 8px 1.4em; padding: 0; font-family: monospace;' },
					fakeFilter.map(function(rule) {
						return E('li', { 'style': 'margin-bottom: 2px;' }, E('code', {}, String(rule)));
					})));
			} else {
				nodes.push(E('p', {}, _('No filter rules.')));
			}

			nodes.push(E('h4', {}, _('nameserver-policy rules')));
			if (policyKeys.length) {
				nodes.push(E('table', { 'class': 'table', 'style': 'width: 100%; margin-bottom: 8px;' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, _('Domain / Rule-set key')),
						E('th', {}, _('Upstream or block action'))
					])),
					E('tbody', {}, policyKeys.map(function(k) {
						var v = policy[k];
						var text = Array.isArray(v) ? v.join(', ') : (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v));
						return E('tr', {}, [
							E('td', {}, E('code', {}, k)),
							E('td', { 'style': 'word-break: break-all;' }, E('code', {}, text))
						]);
					}))
				]));
			} else {
				nodes.push(E('p', {}, _('No nameserver-policy rules.')));
			}

			nodes.push(E('h4', {}, _('Compiled DNS YAML')));
			nodes.push(E('pre', {
				'style': 'max-height: 300px; overflow: auto; padding: 8px; border: 1px solid rgba(128,128,128,0.35); border-radius: 4px; font-size: 12px; white-space: pre;'
			}, yaml || _('(empty)')));

			ui.showModal(_('DNS Compile Preview'), [
				E('div', { 'style': 'max-height: 70vh; overflow: auto;' }, [
					E('p', { 'class': 'cbi-value-description' }, _('Preview uses the saved UCI configuration and active profile; no files are modified.')),
					E('div', {}, nodes)
				]),
				E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Close'))
				])
			]);
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('DNS preview failed: ') + errText(e)), 'error');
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
					ui.addNotification(null, E('p', {}, msg + ' ' + _('Warning: ') + warnings.join(_('; '))), 'warning');
				} else {
					ui.addNotification(null, E('p', {}, msg), 'success');
				}
			});
		}).catch(notifyError);
	},

	buildAccessModeSection: function() {
		var self = this;

		var compareTable = E('table', {
			'class': 'table',
			'style': 'width: 100%; margin-top: 8px; font-size: 92%; border-collapse: collapse;'
		}, [
			E('thead', {}, E('tr', {}, [
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('Aspect')),
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('DNAT Mode (default)')),
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('Exclusive :53 Mode'))
			])),
			E('tbody', {}, [
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('Listening Setup')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('dnsmasq keeps :53; Chord Tap listens on the Tap port and forwards to the core port')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('Chord listens on :53 directly; dnsmasq moves to the backup port'))
				]),
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('Client Source IP')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('Passed through by the Tap, preserving the real client source IP')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('Received directly by Chord, preserving the source IP naturally'))
				]),
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('Use Case')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('Works alongside DHCP, RA, and local resolution; suitable as the default mode')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('All DNS queries go to Chord; watch for conflicts with other services using :53'))
				])
			])
		]);

		var notice = this.state.access_mode === 'exclusive_53'
			? E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c;'
			}, _('Currently in Exclusive :53 Mode: after Save & Apply, dnsmasq moves to the backup port and Chord listens on :53 directly. Make sure LAN DHCP advertises this router as DNS.'))
			: E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, _('Currently in DNAT Mode: dnsmasq keeps listening on :53, and LAN queries are DNATed by the firewall to Chord DNS Tap.'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('DNS Access Mode')),
			fieldRow(
				_('Access Mode'),
				_('Choose DNAT or Exclusive :53 mode; after switching, verify the DHCP DNS address and firewall rules.'),
				this.buildSelect('access_mode', [
					['dnat', _('DNAT Mode (default, dnsmasq on :53 + Chord DNS Tap)')],
					['exclusive_53', _('Exclusive :53 Mode (Chord listens on :53, dnsmasq uses backup port)')]
				], function() { this.rerender(); }, chordUI.WIDTH.MEDIUM)
			),
			notice,
			compareTable,
			fieldRow(_('DNS Tap Port'), _('Receives LAN DNS requests in DNAT mode.'), this.buildInput('tap_port', chordUI.WIDTH.PORT)),
			fieldRow(_('Core DNS Port'), _('DNS port listened on by the concord core; forwarded by the Tap.'), this.buildInput('core_dns_port', chordUI.WIDTH.PORT)),
			fieldRow(_('dnsmasq Backup Port'), _('Port dnsmasq moves to in Exclusive :53 mode.'), this.buildInput('dnsmasq_backup_port', chordUI.WIDTH.PORT))
		]);
	},

	buildResolutionSection: function() {
		var self = this;

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Dual-Axis DNS and Resolution Mode')),
			fieldRow(
				_('DNS Working Mode'),
				_('Managed: chord-helper compiles dual-axis DNS and Fake-IP filtering automatically. Passthrough: skip automatic DNS rewriting and keep the profile DNS section as-is.'),
				this.buildSelect('mode', [
					['managed', _('Managed (automatic dual-axis DNS)')],
					['passthrough', _('Passthrough (keep profile DNS as-is)')]
				], null, chordUI.WIDTH.MEDIUM)
			),
			fieldRow(
				_('Resolution Mode'),
				_('Fake-IP routes by fake-ip-filter order. Real-IP (redir-host) returns real addresses and lets the proxy axis and rules choose the egress.'),
				this.buildSelect('enhanced_mode', [
					['fake-ip', _('Fake-IP')],
					['real-ip', _('Real-IP (redir-host)')]
				], null, '260px')
			),
			fieldRow(
				_('Rule Axis'),
				_('Auto: generated from the profile, overrides, and adblock rules on every compile. Manual: lock and use the Fake-IP filter and nameserver-policy fields below.'),
				this.buildSelect('rule_mode', [
					['auto', _('Auto (recommended)')],
					['manual', _('Manual (set manual_dirty=1)')]
				], function() {
					if (this.state.rule_mode === 'manual')
						this.state.manual_dirty = '1';
					else
						this.state.manual_dirty = '0';
					this.rerender();
				}, '260px')
			),
			fieldRow(
				_('Direct Axis'),
				_('When enabled, read ISP DNS from the system resolv.conf.auto first; fall back to direct DNS below or public DoH if unavailable. No region-specific ISP DNS is hardcoded.'),
				this.buildCheckbox('auto_isp_dns', _('Auto-read system upstream DNS (auto_isp_dns)'))
			),
			fieldRow(
				_('IPv6 DNS'),
				_('Allow IPv6 upstream DNS resolution and use.'),
				this.buildCheckbox('ipv6_dns', _('Enable IPv6 DNS'))
			),
			fieldRow(
				_('Fake-IP Range'),
				_('Fake-IP address pool range, for example 198.18.0.1/16.'),
				this.buildInput('fake_ip_range', '260px')
			),
			fieldRow(
				_('Local Domain Suffix'),
				_('LAN and local domains use direct DNS first.'),
				this.buildInput('local_domain', '260px')
			),
			fieldRow(
				_('Real-IP Proxy DNS Binding'),
				_('group_suffix: append #<default proxy group> to proxy DNS upstreams. respect_rules: enable respect-rules so DNS queries follow routing rules.'),
				this.buildSelect('real_ip_proxy_mode', [
					['group_suffix', _('group_suffix (append proxy group suffix)')],
					['respect_rules', _('respect_rules (follow routing rules)')]
				], null, '260px')
			),
			fieldRow(
				_('Default Proxy Group'),
				_('Default proxy group for Real-IP mode and override fallback; leave empty to use the MATCH target group.'),
				this.buildInput('default_proxy_group', '260px')
			),
			fieldRow(
				_('Direct DNS Upstreams'),
				_('One upstream per line. The direct axis handles CN and direct rules; when auto_isp_dns is available, system-detected DNS takes precedence.'),
				this.buildTextarea('direct_dns_text', 4, chordUI.WIDTH.TEXTAREA)
			),
			fieldRow(
				_('Proxy DNS Upstreams'),
				_('One upstream per line. The proxy axis resolves overseas and proxied domains to avoid DNS leaks.'),
				this.buildTextarea('proxy_dns_text', 4, chordUI.WIDTH.TEXTAREA)
			)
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
			}, _('Currently in Auto mode (manual_dirty=0): DNS is generated from the profile, top overrides, and adblock rules at compile time.')));
		}

		manualChildren.push(
			fieldRow(
				_('Fake-IP Filter Rules'),
				_('Active in Manual mode. One fake-ip-filter rule per line in priority order. Order semantics: Allow → Direct → Proxy → Block/Adblock → local and direct rules → MATCH,fake-ip.'),
				this.buildTextarea('fake_ip_filter_text', 6, chordUI.WIDTH.TEXTAREA)
			),
			fieldRow(
				_('nameserver-policy'),
				_('Active in Manual mode. One "key = value" per line. Explicit domain keys take precedence over rule-set: keys, useful for Allow exceptions.'),
				this.buildTextarea('nameserver_policy_text', 6, chordUI.WIDTH.TEXTAREA)
			)
		);

		return E('div', {}, [
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Manual Axis (Advanced)')),
				E('div', {}, manualChildren)
			]),
			this.buildPreviewSection()
		]);
	},

	buildPreviewSection: function() {
		var self = this;

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('DNS Compile Preview and Auto-Derivation')),
			E('p', { 'class': 'cbi-value-description' },
				_('"Preview DNS Compile" calls chord-helper preview-dns to show generated filter rules, nameserver-policy, and full DNS YAML. "Import Auto-Derived Results" writes derived results into UCI manual fields.')),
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
			])
		]);
	},

	buildContent: function() {
		var self = this;

		chordUI.ensureStyles();
		if (!this.activeTab)
			this.activeTab = 'resolution';

		var tabsEl = chordUI.tabs([
			{ key: 'resolution', label: _('Dual-Axis Resolution'), content: this.buildResolutionSection() },
			{ key: 'access', label: _('Access & Ports'), content: this.buildAccessModeSection() },
			{ key: 'manual', label: _('Manual Rules & Preview'), content: this.buildManualSection() }
		], this.activeTab, function(key) {
			self.activeTab = key;
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord DNS Settings')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Configure DNS access mode, Fake-IP / Real-IP resolution axis, and Auto / Manual rule axis. Save & Apply recompiles and validates the configuration.')),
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
		this.root = E('div', { 'class': 'chord-dns-view' });
		this.root.appendChild(this.buildContent());
		return this.root;
	},

	handleSave: function() {
		var self = this;
		return this.saveSettings().then(function() {
			return self.reloadStateAndRender();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('DNS settings saved.')), 'info');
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
			ui.addNotification(null, E('p', {}, _('Restored to the saved configuration.')), 'info');
		}).catch(notifyError);
	}
});
