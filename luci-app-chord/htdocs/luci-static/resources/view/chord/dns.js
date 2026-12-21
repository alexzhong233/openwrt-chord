'use strict';

'require view';
'require ui';
'require rpc';
'require uci';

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
		return _('未知错误');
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
	ui.addNotification(null, E('p', {}, _('操作失败：') + errText(e)), 'error');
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
	}, _('取消')));

	var okBtn = E('button', {
		'class': 'btn cbi-button ' + (okClass || 'cbi-button-apply'),
		'click': function() {
			okBtn.disabled = true;
			ui.hideModal();
			Promise.resolve().then(onOk).catch(notifyError);
		}
	}, okLabel || _('确定'));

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

return view.extend({
	load: function() {
		return uci.load('chord').then(function() {
			return readDnsState();
		});
	},

	buildSelect: function(key, options, onAfterChange) {
		var self = this;
		var sel = E('select', { 'class': 'cbi-input-select' });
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

	buildInput: function(key) {
		var self = this;
		var input = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%;',
			'value': self.state[key] || ''
		});
		input.addEventListener('input', function() { self.state[key] = input.value; });
		input.addEventListener('change', function() { self.state[key] = input.value; });
		return input;
	},

	buildTextarea: function(key, rows) {
		var self = this;
		var ta = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': String(rows || 4),
			'spellcheck': 'false',
			'style': 'width: 100%; font-family: monospace;'
		}, self.state[key] || '');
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
			return Promise.reject(new Error(_('端口必须为 1–65535 之间的整数。')));

		if (s.mode === 'managed' && s.enhanced_mode === 'fake-ip' && !trim(s.fake_ip_range))
			return Promise.reject(new Error(_('Fake-IP 网段不能为空。')));

		var policy = [];
		if (manual) {
			policy = policyLines(s.nameserver_policy_text);
			for (var i = 0; i < policy.length; i++) {
				var line = policy[i];
				if (line.indexOf('=') <= 0 && line.indexOf(': ') <= 0)
					return Promise.reject(new Error(_('nameserver-policy 每行需使用“键 = 值”格式。')));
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
				throw new Error(res.error || _('预览失败'));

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
					E('strong', {}, _('默认代理组：')),
					' ',
					E('code', {}, preview.default_proxy_group || _('未确定'))
				]),
				E('div', {}, [
					E('strong', {}, _('自动读取的 ISP DNS：')),
					' ',
					E('code', {}, ispDns.length ? ispDns.join(', ') : _('无'))
				])
			]));

			if (warnings.length) {
				nodes.push(E('div', {
					'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c;'
				}, [
					E('strong', {}, _('编译警告')),
					E('ul', { 'style': 'margin: 4px 0 0 1.2em; padding: 0;' },
						warnings.map(function(w) { return E('li', {}, String(w)); }))
				]));
			}

			nodes.push(E('h4', {}, _('Fake-IP 过滤规则顺序（fake-ip-filter）')));
			if (fakeFilter.length) {
				nodes.push(E('ol', { 'style': 'margin: 0 0 8px 1.4em; padding: 0; font-family: monospace;' },
					fakeFilter.map(function(rule) {
						return E('li', { 'style': 'margin-bottom: 2px;' }, E('code', {}, String(rule)));
					})));
			} else {
				nodes.push(E('p', {}, _('无过滤规则。')));
			}

			nodes.push(E('h4', {}, _('nameserver-policy 策略')));
			if (policyKeys.length) {
				nodes.push(E('table', { 'class': 'table', 'style': 'width: 100%; margin-bottom: 8px;' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, _('域名 / 规则集键')),
						E('th', {}, _('上游或拦截动作'))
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
				nodes.push(E('p', {}, _('无 nameserver-policy 策略。')));
			}

			nodes.push(E('h4', {}, _('编译后的 DNS YAML')));
			nodes.push(E('pre', {
				'style': 'max-height: 300px; overflow: auto; padding: 8px; border: 1px solid rgba(128,128,128,0.35); border-radius: 4px; font-size: 12px; white-space: pre;'
			}, yaml || _('（空）')));

			ui.showModal(_('DNS 编译预览'), [
				E('div', { 'style': 'max-height: 70vh; overflow: auto;' }, [
					E('p', { 'class': 'cbi-value-description' }, _('预览基于已保存的 UCI 配置与当前 Profile，不会修改任何文件。')),
					E('div', {}, nodes)
				]),
				E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('关闭'))
				])
			]);
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('DNS 预览失败：') + errText(e)), 'error');
		});
	},

	requestImportAuto: function() {
		var self = this;
		var locked = this.isLocked();
		var message = locked
			? _('当前处于手动锁定状态（manual_dirty=1）。导入自动推导结果会覆盖手动 DNS 字段并解除锁定，是否继续？')
			: _('将用自动推导结果写入 UCI 手动 DNS 字段（fake_ip_filter、nameserver_policy 等），是否继续？');

		confirmModal(_('一键导入自动推导结果'), message, _('导入'), 'cbi-button-apply', function() {
			return self.doImportAuto(false);
		});
	},

	requestReset: function() {
		var self = this;
		confirmModal(
			_('重置为自动推导'),
			_('将清除手动锁定状态与手动 DNS 字段，并重新导入自动推导结果，是否继续？'),
			_('重置'),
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
				throw new Error(res.error || _('导入失败'));
			return self.reloadStateAndRender().then(function() {
				var msg = _('已导入自动推导 DNS 结果。');
				var warnings = (res && Array.isArray(res.warnings)) ? res.warnings : [];
				if (warnings.length) {
					ui.addNotification(null, E('p', {}, msg + ' ' + _('警告：') + warnings.join('；')), 'warning');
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
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('维度')),
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('DNAT 模式（默认）')),
				E('th', { 'style': 'text-align: left; padding: 4px 6px;' }, _('独占 :53 模式'))
			])),
			E('tbody', {}, [
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('监听关系')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('dnsmasq 保留 :53，Chord Tap 在 Tap 端口接收并转发至核心端口')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('Chord 直接监听 :53，dnsmasq 迁移到备用端口'))
				]),
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('客户端源 IP')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('由 Tap 透传并保留真实客户端源 IP')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('由 Chord 直接接收，天然保留源 IP'))
				]),
				E('tr', {}, [
					E('td', { 'style': 'padding: 4px 6px;' }, _('适用场景')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('与 DHCP、RA 和本地解析共存，适合作为默认模式')),
					E('td', { 'style': 'padding: 4px 6px;' }, _('所有 DNS 查询统一进入 Chord，需留意与其它占用 :53 的服务冲突'))
				])
			])
		]);

		var notice = this.state.access_mode === 'exclusive_53'
			? E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c;'
			}, _('当前为独占 :53 模式：保存并应用后 dnsmasq 将迁移到备用端口，Chord 直接监听 :53。请确认局域网 DHCP 下发的 DNS 指向本路由器。'))
			: E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, _('当前为 DNAT 模式：dnsmasq 继续监听 :53，局域网查询经防火墙 DNAT 转入 Chord DNS Tap。'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('DNS 接入方式')),
			fieldRow(
				_('接入模式'),
				_('选择 DNAT 模式或独占 :53 模式；切换后请同步确认 DHCP 下发的 DNS 地址与防火墙规则。'),
				this.buildSelect('access_mode', [
					['dnat', _('DNAT 模式（默认，dnsmasq 监听 :53 + Chord DNS Tap）')],
					['exclusive_53', _('独占 :53 模式（Chord 直接监听 :53，dnsmasq 使用备用端口）')]
				], function() { this.rerender(); })
			),
			notice,
			compareTable,
			fieldRow(_('DNS Tap 端口'), _('DNAT 模式下监听并接收局域网 DNS 请求。'), this.buildInput('tap_port')),
			fieldRow(_('核心 DNS 端口'), _('concord 核心监听的 DNS 端口，由 Tap 转发。'), this.buildInput('core_dns_port')),
			fieldRow(_('dnsmasq 备用端口'), _('独占 :53 模式下 dnsmasq 迁移到的端口。'), this.buildInput('dnsmasq_backup_port'))
		]);
	},

	buildDnsSection: function() {
		var self = this;
		var locked = this.isLocked();
		var children = [];

		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('双轴 DNS 与解析模式')),
			fieldRow(
				_('DNS 工作模式'),
				_('托管模式：由 chord-helper 自动编译双轴 DNS 与 Fake-IP 过滤；透传模式：跳过 DNS 自动改写，直接保留 Profile 中的 DNS 部分。'),
				this.buildSelect('mode', [
					['managed', _('托管模式（双轴 DNS 自动编译）')],
					['passthrough', _('透传模式（原样保留 Profile DNS）')]
				])
			),
			fieldRow(
				_('解析模式'),
				_('Fake-IP 模式按 fake-ip-filter 顺序分流；Real-IP（redir-host）返回真实地址，由代理轴与规则共同决定出口。'),
				this.buildSelect('enhanced_mode', [
					['fake-ip', _('Fake-IP')],
					['real-ip', _('Real-IP（redir-host）')]
				])
			),
			fieldRow(
				_('规则轴'),
				_('自动推导：每次编译根据 Profile、覆写与广告规则实时生成；手动编辑：锁定使用下方 Fake-IP 过滤规则与 nameserver-policy 字段。'),
				this.buildSelect('rule_mode', [
					['auto', _('自动推导（推荐）')],
					['manual', _('手动编辑（锁定 manual_dirty=1）')]
				], function() {
					if (this.state.rule_mode === 'manual')
						this.state.manual_dirty = '1';
					else
						this.state.manual_dirty = '0';
					this.rerender();
				})
			),
			fieldRow(
				_('直连轴'),
				_('启用后优先从系统 resolv.conf.auto 读取当前网络下发的 ISP DNS；若不可用则回退到下方直连 DNS 或公共 DoH。不会硬编码任何地区运营商 DNS。'),
				this.buildCheckbox('auto_isp_dns', _('自动读取系统上游 DNS（auto_isp_dns）'))
			),
			fieldRow(
				_('IPv6 DNS'),
				_('允许解析与使用 IPv6 上游 DNS。'),
				this.buildCheckbox('ipv6_dns', _('启用 IPv6 DNS'))
			),
			fieldRow(
				_('Fake-IP 网段'),
				_('Fake-IP 地址池范围，例如 198.18.0.1/16。'),
				this.buildInput('fake_ip_range')
			),
			fieldRow(
				_('本地域名后缀'),
				_('局域网或本地域名会优先走直连 DNS。'),
				this.buildInput('local_domain')
			),
			fieldRow(
				_('Real-IP 代理 DNS 绑定方式'),
				_('group_suffix：在代理 DNS 上游后追加 #<默认代理组>；respect_rules：启用 respect-rules，让 DNS 请求遵循分流规则选择出口。'),
				this.buildSelect('real_ip_proxy_mode', [
					['group_suffix', _('group_suffix（追加代理组后缀）')],
					['respect_rules', _('respect_rules（遵循分流规则）')]
				])
			),
			fieldRow(
				_('默认代理组'),
				_('Real-IP 模式与覆写回退使用的默认代理组；留空时使用 MATCH 目标组。'),
				this.buildInput('default_proxy_group')
			),
			fieldRow(
				_('直连 DNS 上游'),
				_('每行一个上游地址。直连轴用于 CN 与直连规则；auto_isp_dns 可用时优先使用系统读取结果。'),
				this.buildTextarea('direct_dns_text', 4)
			),
			fieldRow(
				_('代理 DNS 上游'),
				_('每行一个上游地址。代理轴用于海外与代理域名解析，避免 DNS 泄漏。'),
				this.buildTextarea('proxy_dns_text', 4)
			)
		]));

		var manualChildren = [];

		if (locked) {
			manualChildren.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #e6a23c; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;'
			}, [
				E('div', { 'style': 'flex: 1 1 320px;' }, [
					E('strong', {}, _('手动 DNS 已锁定（manual_dirty=1）')),
					E('div', {}, _('自动推导结果不会覆盖当前手动 DNS 字段；如需让自动推导生效，请点击“重置为自动推导”或使用“一键导入自动推导结果”。'))
				]),
				E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': function() { self.requestReset(); }
				}, _('重置为自动推导'))
			]));
		} else {
			manualChildren.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, _('当前为自动推导模式（manual_dirty=0）：编译时按 Profile、置顶覆写与广告规则实时生成 DNS。')));
		}

		manualChildren.push(
			fieldRow(
				_('Fake-IP 过滤规则'),
				_('手动编辑模式下生效，每行一条按优先级排列的 fake-ip-filter 规则。顺序语义：Allow → Direct → Proxy → Block/Adblock → 本地与直连规则 → MATCH,fake-ip。'),
				this.buildTextarea('fake_ip_filter_text', 6)
			),
			fieldRow(
				_('nameserver-policy'),
				_('手动编辑模式下生效，每行“键 = 值”。显式域名键优先于 rule-set: 键，可用于 Allow 等例外策略。'),
				this.buildTextarea('nameserver_policy_text', 6)
			)
		);

		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('手动编辑轴（高级）')),
			E('div', {}, manualChildren)
		]));

		return E('div', {}, children);
	},

	buildContent: function() {
		var self = this;

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord DNS 设置')),
			E('div', { 'class': 'cbi-map-descr' },
				_('配置 DNS 接入模式、Fake-IP / Real-IP 解析轴与自动推导 / 手动编辑轴。保存并应用后会重新编译并校验配置。')),
			this.buildDnsSection(),
			this.buildAccessModeSection(),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('DNS 编译预览与自动推导')),
				E('p', { 'class': 'cbi-value-description' },
					_('“预览 DNS 编译结果”调用 chord-helper preview-dns 查看生成的过滤规则、nameserver-policy 与完整 DNS YAML；“一键导入自动推导结果”会把推导结果写入 UCI 手动字段。')),
				E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.showPreview(); }
					}, _('预览 DNS 编译结果')),
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function() { self.requestImportAuto(); }
					}, _('一键导入自动推导结果')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function() { self.requestReset(); }
					}, _('重置为自动推导'))
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveApply(ev, '0'); }
					}, _('保存并应用')),
					E('button', {
						'class': 'btn cbi-button cbi-button-save',
						'click': function(ev) { self.handleSave(ev); }
					}, _('保存')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) { self.handleReset(ev); }
					}, _('放弃修改'))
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
			ui.addNotification(null, E('p', {}, _('DNS 设置已保存。')), 'info');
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
			ui.addNotification(null, E('p', {}, _('已恢复为已保存的配置。')), 'info');
		}).catch(notifyError);
	}
});
