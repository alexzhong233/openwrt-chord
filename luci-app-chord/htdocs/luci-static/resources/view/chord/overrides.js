'use strict';

'require view';
'require ui';
'require rpc';
'require uci';
'require chord.ui as chordUI';

var callListGroups = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
});

var callListGroupsProfile = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
	params: ['profile'],
});

var callPreviewDns = rpc.declare({
	object: 'luci.chord',
	method: 'preview_dns',
});

var ACTIONS = ['direct', 'proxy', 'block', 'allow'];
var RULE_TYPES = [
	'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD',
	'GEOSITE', 'RULE-SET', 'MATCH', 'IP-CIDR', 'IP-CIDR6', 'GEOIP',
	'PROCESS-NAME', 'AND', 'OR', 'NOT'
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

function notifyError(e) {
	ui.addNotification(null, E('p', {}, _('Operation failed: ') + errText(e)), 'error');
}

function actionLabel(action) {
	switch (action) {
	case 'proxy':
		return _('Proxy');
	case 'block':
		return _('Block');
	case 'allow':
		return _('Allow');
	default:
		return _('Direct');
	}
}

function normalizeAction(v) {
	var s = trim(v).toLowerCase();
	if (s === 'proxy' || s === 'prox')
		return 'proxy';
	if (s === 'block' || s === 'reject')
		return 'block';
	if (s === 'allow' || s === 'whitelist')
		return 'allow';
	return 'direct';
}

function normalizeActionKey(v) {
	var s = trim(v).toLowerCase();
	if (!s)
		return '';
	if (s.indexOf('allow') >= 0 || s.indexOf('whitelist') >= 0)
		return 'allow';
	if (s.indexOf('block') >= 0 || s.indexOf('reject') >= 0 ||
	    s.indexOf('refus') >= 0 || s.indexOf('nxdomain') >= 0 || s.indexOf('deny') >= 0)
		return 'block';
	if (s.indexOf('fake') >= 0 || s.indexOf('proxy') >= 0 || s.indexOf('remote') >= 0)
		return 'proxy';
	if (s.indexOf('real-ip') >= 0 || s.indexOf('real_ip') >= 0 || s.indexOf('direct') >= 0 || s.indexOf('local') >= 0)
		return 'direct';
	return '';
}

function actionTextFor(action, rawValue) {
	var val = trim(rawValue);
	if (action === 'allow')
		return _('Allow');
	if (action === 'direct')
		return /real[-_]?ip/i.test(val) ? _('Real-IP') : _('Direct');
	if (action === 'proxy')
		return /fake[-_]?ip/i.test(val) ? _('Fake-IP') : _('Proxy');
	if (action === 'block')
		return _('Block');
	if (val)
		return val;
	return _('Rule');
}

function normalizeSourceValue(v) {
	var s = trim(v).toLowerCase();
	if (s === 'user' || s === 'override' || s === 'overrides' || s === 'top' ||
	    s === 'user_override' || s === 'user-override' || s === 'custom')
		return 'user';
	if (s === 'addon' || s === 'adblock' || s === 'ad' || s === 'ads' ||
	    s === 'preset' || s === 'presets' || s === 'provider' || s === 'rule-provider')
		return 'addon';
	if (s === 'builtin' || s === 'built-in' || s === 'profile' || s === 'default' ||
	    s === 'auto' || s === 'system')
		return 'builtin';
	return '';
}

function isAdblockHint(text) {
	var s = trim(text).toLowerCase();
	if (!s)
		return false;
	return /anti[_-]?ad|category[_-]?ads|adblock/.test(s);
}

function splitDomains(text) {
	return String(text == null ? '' : text)
		.split(/[\s,]+/)
		.map(trim)
		.filter(function(x) { return x.length > 0; })
		.map(function(x) { return x.toLowerCase(); });
}

function cleanPattern(p) {
	var s = trim(p).toLowerCase();
	return s.replace(/^(full:|domain:|keyword:|regexp:)/, '');
}

function findUserOverride(condition, overrides) {
	var text = trim(condition).toLowerCase();
	if (!text || !Array.isArray(overrides) || !overrides.length)
		return null;
	for (var i = 0; i < overrides.length; i++) {
		var pattern = cleanPattern(overrides[i].pattern);
		if (pattern && (text.indexOf(pattern) >= 0 || pattern.indexOf(text) >= 0))
			return overrides[i];
	}
	return null;
}

function parseFilterLine(line, overrides) {
	var text = trim(line);
	if (!text || text.charAt(0) === '#')
		return null;

	var parts = text.split(/\s*,\s*/).map(trim).filter(function(x) { return x.length > 0; });
	var condition = text;
	var value = '';

	if (parts.length >= 2) {
		var first = parts[0].toUpperCase();
		if (first === 'MATCH') {
			condition = 'MATCH';
			value = parts.slice(1).join(', ');
		} else if (RULE_TYPES.indexOf(first) >= 0) {
			condition = parts[0] + ',' + parts[1];
			if (parts.length > 2)
				value = parts.slice(2).join(', ');
		} else {
			condition = parts[0];
			value = parts.slice(1).join(', ');
		}
	}

	var action = normalizeActionKey(value) || normalizeActionKey(condition);
	var source;
	var userRule = findUserOverride(condition, overrides);

	if (isAdblockHint(text)) {
		source = 'addon';
	} else if (userRule) {
		source = 'user';
		if (!action)
			action = userRule.action;
	} else {
		source = 'builtin';
	}

	return {
		source: source,
		action: action || 'builtin',
		actionText: action ? actionTextFor(action, value) : _('Filter'),
		condition: condition,
		value: value
	};
}

function rowFromPolicy(key, val, overrides) {
	var valText = Array.isArray(val) ? val.join(', ') :
		((val && typeof val === 'object') ? JSON.stringify(val) : String(val == null ? '' : val));
	var action = normalizeActionKey(valText);
	if (!action && /rcode:\/\//i.test(valText))
		action = 'block';
	if (!action && /fake[-_]?ip/i.test(valText))
		action = 'proxy';
	if (!action && /real[-_]?ip|direct/i.test(valText))
		action = 'direct';

	var source;
	var userRule = findUserOverride(key, overrides);
	if (isAdblockHint(key + ' ' + valText)) {
		source = 'addon';
	} else if (userRule) {
		source = 'user';
		if (!action)
			action = userRule.action;
	} else {
		source = 'builtin';
	}

	return {
		source: source,
		action: action || 'builtin',
		actionText: action ? actionTextFor(action, valText) : _('Policy'),
		condition: key,
		value: valText
	};
}

function normalizeRulePreview(raw, overrides) {
	var list = [];
	if (Array.isArray(raw)) {
		list = raw;
	} else if (raw && typeof raw === 'object') {
		if (Array.isArray(raw.rows))
			list = raw.rows;
		else if (Array.isArray(raw.rules))
			list = raw.rules;
		else if (Array.isArray(raw.items))
			list = raw.items;
	}

	var out = [];
	list.forEach(function(item) {
		if (item == null)
			return;
		if (typeof item === 'string') {
			var parsed = parseFilterLine(item, overrides);
			if (parsed)
				out.push(parsed);
			return;
		}
		if (typeof item !== 'object')
			return;

		var condition = trim(
			item.domain != null ? item.domain :
			(item.condition != null ? item.condition :
			(item.match != null ? item.match :
			(item.pattern != null ? item.pattern :
			(item.key != null ? item.key :
			(item.rule != null ? item.rule :
			(item.selector != null ? item.selector :
			(item.name != null ? item.name : '')))))))
		);

		var targetRaw = item.target != null ? item.target :
			(item.target_group != null ? item.target_group :
			(item.group != null ? item.group :
			(item.policy != null ? item.policy :
			(item.value != null ? item.value :
			(item.upstream != null ? item.upstream :
			(item.nameserver != null ? item.nameserver :
			(item.action_value != null ? item.action_value : '')))))));
		var target = '';
		if (Array.isArray(targetRaw))
			target = targetRaw.join(', ');
		else if (targetRaw && typeof targetRaw === 'object') {
			try {
				target = JSON.stringify(targetRaw);
			} catch (e) {
				target = String(targetRaw);
			}
		} else {
			target = trim(targetRaw);
		}

		var rawAction = trim(item.action != null ? item.action :
			(item.kind != null ? item.kind :
			(item.type != null ? item.type :
			(item.mode != null ? item.mode : ''))));
		var sourceRaw = item.source != null ? item.source :
			(item.origin != null ? item.origin :
			(item.layer != null ? item.layer :
			(item.category != null ? item.category : '')));
		var source = normalizeSourceValue(sourceRaw);
		var userRule = findUserOverride(condition, overrides);

		if (!source) {
			if (isAdblockHint(condition + ' ' + target + ' ' + rawAction))
				source = 'addon';
			else if (userRule)
				source = 'user';
			else
				source = 'builtin';
		}

		var action = normalizeActionKey(rawAction) || normalizeActionKey(target);
		if (!action && /rcode:\/\//i.test(target))
			action = 'block';
		if (!action && /fake[-_]?ip/i.test(target))
			action = 'proxy';
		if (!action && /real[-_]?ip|direct/i.test(target))
			action = 'direct';
		if (!action && userRule && source === 'user')
			action = userRule.action;

		var label = '';
		if (rawAction && !/^(domain|match|rule|filter|policy|fake[-_]?ip|real[-_]?ip)$/i.test(rawAction))
			label = rawAction;
		if (!label)
			label = action ? actionTextFor(action, target) : _('Rule');

		out.push({
			source: source,
			action: action || 'builtin',
			actionText: label,
			condition: condition || '—',
			value: target
		});
	});

	return out;
}

function buildPreviewRows(preview, overrides) {
	var hasRulePreview = preview && preview.rule_preview != null &&
		(Array.isArray(preview.rule_preview) || typeof preview.rule_preview === 'object');
	if (hasRulePreview)
		return normalizeRulePreview(preview.rule_preview, overrides);

	var rows = [];
	var filter = (preview && Array.isArray(preview.fake_ip_filter)) ? preview.fake_ip_filter : [];
	filter.forEach(function(line) {
		var parsed = parseFilterLine(line, overrides);
		if (parsed)
			rows.push(parsed);
	});

	var policy = preview && preview.nameserver_policy;
	if (policy && typeof policy === 'object' && !Array.isArray(policy)) {
		Object.keys(policy).forEach(function(key) {
			rows.push(rowFromPolicy(key, policy[key], overrides));
		});
	}
	return rows;
}

function sectionName(sec) {
	return sec ? trim(sec['.name'] || sec.name || sec['@name'] || '') : '';
}

function sectionsOfType(type) {
	var secs = uci.sections('chord', type) || [];
	if (!Array.isArray(secs)) {
		secs = Object.keys(secs).map(function(k) {
			var s = secs[k] || {};
			if (!sectionName(s))
				s['.name'] = k;
			return s;
		});
	}
	return secs;
}

function readOverrides() {
	var rows = [];
	sectionsOfType('override').forEach(function(sec) {
		var action = normalizeAction(sec.action || sec.action_type || sec.mode || sec.rule);
		var rawDomain = sec.domain !== undefined ? sec.domain :
			(sec.domains !== undefined ? sec.domains :
			(sec.domain_list !== undefined ? sec.domain_list :
			(sec.payload !== undefined ? sec.payload : '')));
		var domain = Array.isArray(rawDomain) ? rawDomain.join(', ') : String(rawDomain == null ? '' : rawDomain);
		var rawTarget = sec.target_group !== undefined ? sec.target_group :
			(sec.group !== undefined ? sec.group :
			(sec.proxy_group !== undefined ? sec.proxy_group :
			(sec.target !== undefined ? sec.target : '')));
		var target = Array.isArray(rawTarget) ? trim(rawTarget[0]) : trim(rawTarget);
		rows.push({
			_key: 'row-' + rows.length,
			section: sectionName(sec),
			action: action,
			domain: domain,
			target_group: action === 'proxy' ? target : ''
		});
	});
	return rows;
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

return view.extend({
	load: function() {
		return uci.load('chord').then(function() {
			var profile = trim(uci.get('chord', 'global', 'profile'));
			return (profile ? callListGroupsProfile(profile) : callListGroups()).then(function(raw) {
				var res = unwrapResult(raw);
				if (res && res.ok === false)
					throw new Error(res.error || _('Unable to read policy groups'));
				res = res || {};
				return {
					groups: Array.isArray(res.groups) ? res.groups.map(function(g) { return trim(g); }).filter(function(g) { return g.length > 0; }) : [],
					match_target: trim(res.match_target),
					rule_providers: Array.isArray(res.rule_providers) ? res.rule_providers.map(function(p) { return trim(p); }).filter(function(p) { return p.length > 0; }) : [],
					error: null
				};
			}).catch(function(e) {
				return {
					groups: [],
					match_target: '',
					rule_providers: [],
					error: errText(e)
				};
			});
		}).then(function(groupsData) {
			var rows = readOverrides();
			return {
				rows: rows,
				groupsData: groupsData,
				addForm: {
					action: 'direct',
					domains: '',
					target_group: ''
				},
				keySeq: rows.length
			};
		});
	},

	initState: function(data) {
		this.rows = data.rows || [];
		this.groupsData = data.groupsData || { groups: [], match_target: '', rule_providers: [], error: null };
		this.addForm = data.addForm || { action: 'direct', domains: '', target_group: '' };
		this.keySeq = data.keySeq || 0;
		this.groups = this.groupsData.groups || [];
		this.matchTarget = this.groupsData.match_target || '';
		this.activeTab = this.activeTab || 'overrides';
		this.previewState = {
			loaded: false,
			loading: false,
			error: null,
			rows: [],
			search: '',
			source: 'all',
			page: 1,
			pageSize: 25,
			default_group: '',
			isp_dns: [],
			warnings: []
		};
	},

	nextKey: function() {
		this.keySeq = (this.keySeq || 0) + 1;
		return 'new-' + this.keySeq;
	},

	isMissingGroup: function(group) {
		if (!group)
			return false;
		if (this.groupsData.error)
			return false;
		return this.groups.indexOf(group) < 0;
	},

	statusTextForMissing: function(group) {
		return _('Target group does not exist; compile will fall back to the MATCH target group: ') + (this.matchTarget || _('(unknown)'));
	},

	buildGroupSelect: function(current, placeholder, onSelect, disabled) {
		var self = this;
		var sel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box;'
		});
		if (disabled)
			sel.disabled = true;

		var def = E('option', { 'value': '' }, placeholder || _('Default (use MATCH target group)'));
		if (!current)
			def.selected = true;
		sel.appendChild(def);

		this.groups.forEach(function(g) {
			var o = E('option', { 'value': g }, g);
			if (current === g)
				o.selected = true;
			sel.appendChild(o);
		});

		if (current && this.isMissingGroup(current)) {
			var o = E('option', { 'value': current }, current + ' ' + _('(missing, fallback to MATCH)'));
			o.selected = true;
			sel.appendChild(o);
		}

		sel.addEventListener('change', function() {
			onSelect(sel.value);
			self.rerender();
		});
		return sel;
	},

	buildGroupInput: function(current, onInput, disabled) {
		var input = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box;',
			'value': current || '',
			'placeholder': _('Enter target policy group name'),
			'disabled': disabled ? 'disabled' : null
		});
		input.addEventListener('input', function() { onInput(trim(input.value)); });
		input.addEventListener('change', function() { onInput(trim(input.value)); });
		return input;
	},

	buildTargetCell: function(row) {
		if (row.action !== 'proxy')
			return E('span', { 'style': 'opacity: 0.6;' }, '—');

		if (this.groupsData.error) {
			return this.buildGroupInput(row.target_group, function(v) { row.target_group = v; });
		}

		return this.buildGroupSelect(
			row.target_group,
			_('Default (MATCH target group: ') + (this.matchTarget || _('auto')) + _(')'),
			function(v) { row.target_group = v; }
		);
	},

	buildStatusCell: function(row) {
		if (row.action !== 'proxy')
			return E('span', { 'style': 'opacity: 0.7;' }, _('N/A'));

		if (this.groupsData.error)
			return E('span', { 'style': 'color: #b45309;' }, _('Policy group list unavailable; cannot verify target group'));

		if (row.target_group) {
			if (this.isMissingGroup(row.target_group))
				return E('span', { 'style': 'color: #b45309;' }, this.statusTextForMissing(row.target_group));
			return E('span', { 'style': 'color: #2e7d32;' }, _('Matched policy group'));
		}

		return E('span', { 'style': 'opacity: 0.85;' },
			_('Using MATCH target group: ') + (this.matchTarget || _('(auto)')));
	},

	buildRow: function(row) {
		var self = this;

		var actionSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width: 100%; max-width: 160px; box-sizing: border-box;'
		});
		ACTIONS.forEach(function(a) {
			var o = E('option', { 'value': a }, actionLabel(a));
			if (row.action === a)
				o.selected = true;
			actionSel.appendChild(o);
		});
		actionSel.addEventListener('change', function() {
			row.action = actionSel.value;
			if (row.action !== 'proxy')
				row.target_group = '';
			self.rerender();
		});

		var domainInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 360px; min-width: 160px; box-sizing: border-box; font-family: monospace;',
			'value': row.domain || ''
		});
		domainInput.addEventListener('input', function() { row.domain = domainInput.value; });
		domainInput.addEventListener('change', function() { row.domain = domainInput.value; });

		var removeBtn = E('button', {
			'class': 'btn cbi-button cbi-button-remove',
			'click': function() {
				var idx = self.rows.indexOf(row);
				if (idx >= 0)
					self.rows.splice(idx, 1);
				self.rerender();
			}
		}, _('Delete'));

		return E('tr', {}, [
			E('td', { 'style': 'vertical-align: top;' }, actionSel),
			E('td', { 'style': 'vertical-align: top;' }, domainInput),
			E('td', { 'style': 'vertical-align: top;' }, this.buildTargetCell(row)),
			E('td', { 'style': 'vertical-align: top; font-size: 92%;' }, this.buildStatusCell(row)),
			E('td', { 'style': 'vertical-align: top; white-space: nowrap;' }, removeBtn)
		]);
	},

	buildSummary: function() {
		var counts = { direct: 0, proxy: 0, block: 0, allow: 0 };
		this.rows.forEach(function(r) {
			if (counts[r.action] !== undefined)
				counts[r.action]++;
		});

		return E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0;' },
			ACTIONS.map(function(a) {
				return chordUI.badge(actionLabel(a) + _(': ') + counts[a], a);
			}));
	},

	buildTable: function() {
		var self = this;
		var tbody = E('tbody');

		if (!this.rows.length) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No top override rules yet. Add one below.'))
			]));
		} else {
			this.rows.forEach(function(row) {
				tbody.appendChild(self.buildRow(row));
			});
		}

		return E('table', { 'class': 'table chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('Action')),
				E('th', {}, _('Domain / Match condition')),
				E('th', {}, _('Target Policy Group')),
				E('th', {}, _('Status / Fallback')),
				E('th', {}, _('Actions'))
			])),
			tbody
		]);
	},

	buildAddForm: function() {
		var self = this;
		var f = this.addForm;

		var actionSel = E('select', {
			'class': 'cbi-input-select',
			'style': 'width: 100%; max-width: 160px; box-sizing: border-box;'
		});
		ACTIONS.forEach(function(a) {
			var o = E('option', { 'value': a }, actionLabel(a));
			if (f.action === a)
				o.selected = true;
			actionSel.appendChild(o);
		});
		actionSel.addEventListener('change', function() {
			f.action = actionSel.value;
			if (f.action !== 'proxy')
				f.target_group = '';
			self.rerender();
		});

		var domainInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 520px; box-sizing: border-box; font-family: monospace;',
			'value': f.domains || '',
			'placeholder': _('Separate multiple domains with commas or newlines')
		});
		domainInput.addEventListener('input', function() { f.domains = domainInput.value; });
		domainInput.addEventListener('change', function() { f.domains = domainInput.value; });

		var targetControl;
		if (f.action !== 'proxy') {
			targetControl = this.buildGroupInput('', function() {}, true);
		} else if (this.groupsData.error) {
			targetControl = this.buildGroupInput(f.target_group, function(v) { f.target_group = v; });
		} else {
			targetControl = this.buildGroupSelect(
				f.target_group,
				_('Default (MATCH target group: ') + (this.matchTarget || _('auto')) + _(')'),
				function(v) { f.target_group = v; }
			);
		}

		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				var parts = String(f.domains || '').split(/[\s,]+/).map(trim).filter(function(x) { return x.length > 0; });
				if (!parts.length) {
					ui.addNotification(null, E('p', {}, _('Enter at least one domain.')), 'warning');
					return;
				}
				parts.forEach(function(domain) {
					self.rows.push({
						_key: self.nextKey(),
						section: null,
						action: f.action,
						domain: domain,
						target_group: f.action === 'proxy' ? trim(f.target_group) : ''
					});
				});
				f.domains = '';
				if (f.action === 'proxy')
					f.target_group = '';
				self.rerender();
			}
		}, _('Add Override Rule'));

		var warning = '';
		if (f.action === 'proxy' && f.target_group && this.isMissingGroup(f.target_group))
			warning = this.statusTextForMissing(f.target_group);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Add Top Override')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Action')),
				E('div', { 'class': 'cbi-value-field' }, actionSel)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Domain / Match condition')),
				E('div', { 'class': 'cbi-value-field' }, [
					domainInput,
					E('div', { 'class': 'cbi-value-description' },
						_('Supports PassWall-style matching: domain.tld, full:domain.tld, domain:domain.tld, keyword:foo.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Target Policy Group')),
				E('div', { 'class': 'cbi-value-field' }, [
					targetControl,
					E('div', { 'class': 'cbi-value-description' },
						f.action === 'proxy'
							? _('Only the Proxy action uses a target policy group; missing groups fall back to the MATCH target group at compile time.')
							: _('Only the Proxy action can specify a target policy group.')),
					warning ? E('div', { 'style': 'color: #b45309; margin-top: 4px;' }, warning) : ''
				])
			]),
			E('div', { 'style': 'margin-top: 8px;' }, addBtn)
		]);
	},

	userOverrides: function() {
		var list = [];
		(this.rows || []).forEach(function(row) {
			splitDomains(row.domain).forEach(function(pattern) {
				if (pattern)
					list.push({ pattern: pattern, action: normalizeAction(row.action) });
			});
		});
		return list;
	},

	loadPreview: function() {
		var self = this;
		var st = this.previewState;
		if (!st || st.loading)
			return Promise.resolve();

		st.loading = true;
		st.error = null;
		this.renderPreviewResults();

		return callPreviewDns().then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Preview failed'));

			var preview = (res && res.preview && typeof res.preview === 'object') ? res.preview : (res || {});
			st.warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
			st.default_group = trim(preview.default_proxy_group);
			st.isp_dns = Array.isArray(preview.isp_dns) ? preview.isp_dns : [];
			st.rows = buildPreviewRows(preview, self.userOverrides());
			st.loaded = true;
			st.loading = false;
			self.renderPreviewResults();
		}).catch(function(e) {
			st.error = errText(e);
			st.loading = false;
			st.loaded = false;
			self.renderPreviewResults();
		});
	},

	renderPreviewSourceBar: function() {
		var self = this;
		var st = this.previewState;
		var bar = this.previewSourceBar;
		if (!bar)
			return;
		while (bar.firstChild)
			bar.removeChild(bar.firstChild);

		var sources = [
			['all', _('All')],
			['user', _('User Overrides')],
			['addon', _('Addon')],
			['builtin', _('Built-in')]
		];
		sources.forEach(function(def) {
			var active = (st.source === def[0]);
			bar.appendChild(E('button', {
				'type': 'button',
				'class': 'btn cbi-button' + (active ? ' cbi-button-action' : ''),
				'click': function() {
					st.source = def[0];
					st.page = 1;
					self.renderPreviewResults();
				}
			}, def[1]));
		});
	},

	renderPreviewResults: function() {
		var self = this;
		var st = this.previewState;
		if (!st)
			return;

		this.renderPreviewSourceBar();

		if (this.previewMetaBox) {
			while (this.previewMetaBox.firstChild)
				this.previewMetaBox.removeChild(this.previewMetaBox.firstChild);
		}
		if (this.previewTableWrap) {
			while (this.previewTableWrap.firstChild)
				this.previewTableWrap.removeChild(this.previewTableWrap.firstChild);
		}
		if (this.previewPagerBox) {
			while (this.previewPagerBox.firstChild)
				this.previewPagerBox.removeChild(this.previewPagerBox.firstChild);
		}
		if (!this.previewTableWrap || !this.previewMetaBox)
			return;

		if (st.error) {
			this.previewMetaBox.appendChild(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #d9534f;'
			}, [
				E('span', {}, _('Preview failed: ') + st.error),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding: 2px 8px;',
					'click': function() { self.loadPreview(); }
				}, _('Retry'))
			]));
			return;
		}

		if (st.loading) {
			this.previewMetaBox.appendChild(E('div', { 'style': 'margin: 8px 0; opacity: 0.75;' }, _('Loading...')));
			return;
		}

		if (!st.loaded) {
			this.previewMetaBox.appendChild(E('div', { 'style': 'margin: 8px 0; opacity: 0.75;' },
				_('Select this tab or click Refresh Preview to compile and load the effective rules.')));
			return;
		}

		var metaChildren = [
			E('span', {}, _('Default proxy group: ') + (st.default_group || _('Not determined'))),
			E('span', {}, _('Auto-detected ISP DNS: ') +
				(st.isp_dns.length ? st.isp_dns.join(', ') : _('None')))
		];

		if (st.warnings.length) {
			metaChildren.push(E('div', {
				'style': 'flex-basis: 100%; margin-top: 4px; padding: 6px 10px; border-left: 4px solid #e6a23c;'
			}, [
				E('strong', {}, _('Compile warnings')),
				E('ul', { 'style': 'margin: 4px 0 0 1.2em; padding: 0;' },
					st.warnings.map(function(w) { return E('li', {}, String(w)); }))
			]));
		}

		this.previewMetaBox.appendChild(E('div', {
			'style': 'display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 8px 0;'
		}, metaChildren));

		var q = trim(st.search).toLowerCase();
		var filtered = st.rows.filter(function(row) {
			if (st.source !== 'all' && row.source !== st.source)
				return false;
			if (!q)
				return true;
			var haystack = (row.condition + ' ' + row.value + ' ' + row.actionText + ' ' + row.source).toLowerCase();
			return haystack.indexOf(q) >= 0;
		});

		this.previewMetaBox.appendChild(E('div', { 'style': 'font-size: 90%; opacity: 0.78; margin-bottom: 6px;' },
			_('Matching rules: ') + filtered.length + ' / ' + st.rows.length));

		var pageSize = st.pageSize || 25;
		var pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
		if (st.page > pageCount)
			st.page = pageCount;
		if (st.page < 1)
			st.page = 1;

		var tbody = E('tbody');
		var start = (st.page - 1) * pageSize;
		var pageRows = filtered.slice(start, start + pageSize);

		if (!filtered.length) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No matching preview rules.'))
			]));
		} else {
			pageRows.forEach(function(row) {
				var sourceLabel = row.source === 'user' ? _('User Override') :
					(row.source === 'addon' ? _('Addon') : _('Built-in'));
				var actionVariant = (ACTIONS.indexOf(row.action) >= 0) ? row.action : 'neutral';
				var rowClass;
				if (row.source === 'user')
					rowClass = 'chord-row-' + actionVariant;
				else if (row.source === 'addon')
					rowClass = 'chord-row-addon';
				else
					rowClass = 'chord-row-builtin';

				var badgeVariant = (row.source === 'builtin') ? 'builtin' : actionVariant;

				tbody.appendChild(E('tr', { 'class': rowClass }, [
					E('td', { 'style': 'white-space: nowrap;' }, sourceLabel),
					E('td', { 'style': 'white-space: nowrap;' }, chordUI.badge(row.actionText, badgeVariant)),
					E('td', { 'style': 'font-family: monospace; word-break: break-all;' }, row.condition),
					E('td', { 'style': 'font-family: monospace; word-break: break-all;' }, row.value || '—')
				]));
			});
		}

		this.previewTableWrap.appendChild(E('table', { 'class': 'table chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('Source')),
				E('th', {}, _('Action')),
				E('th', {}, _('Domain / Match')),
				E('th', {}, _('Target / Upstream'))
			])),
			tbody
		]));

		if (this.previewPagerBox) {
			this.previewPagerBox.appendChild(chordUI.pager(
				filtered.length, st.page, pageSize,
				function(p) {
					st.page = p;
					self.renderPreviewResults();
				},
				function(size) {
					st.pageSize = size;
					st.page = 1;
					self.renderPreviewResults();
				}
			));
		}
	},

	buildPreviewPane: function() {
		var self = this;
		var st = this.previewState;

		var searchInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Search domain, action, or target'),
			'value': st.search || ''
		});
		searchInput.style.width = '100%';
		searchInput.style.maxWidth = '320px';
		searchInput.style.boxSizing = 'border-box';
		searchInput.addEventListener('input', function() {
			st.search = searchInput.value;
			st.page = 1;
			self.renderPreviewResults();
		});

		this.previewSourceBar = E('div', { 'class': 'chord-filter-buttons' });
		this.previewMetaBox = E('div', {});
		this.previewTableWrap = E('div', { 'style': 'overflow-x: auto; margin-top: 6px;' });
		this.previewPagerBox = E('div', {});

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { self.loadPreview(); }
		}, _('Refresh Preview'));

		var section = E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 10px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('Effective Rule Preview')),
				E('div', { 'style': 'margin-left: auto;' }, refreshBtn)
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Preview compiled DNS rules from the active profile, user overrides, and addon presets. User overrides are highlighted and color-coded by action; profile and built-in rules are muted.')),
			E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0;' }, [
				searchInput,
				this.previewSourceBar
			]),
			this.previewMetaBox,
			this.previewTableWrap,
			this.previewPagerBox
		]);

		this.renderPreviewResults();
		return section;
	},

	buildOverridesPane: function() {
		var gd = this.groupsData;
		var children = [];

		if (gd.error) {
			children.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #d9534f;'
			}, [
				E('strong', {}, _('Unable to read policy group list: ')),
				' ',
				E('span', {}, gd.error),
				E('div', { 'style': 'margin-top: 4px; opacity: 0.85;' },
					_('You can still edit overrides, but target policy groups cannot be verified; missing groups fall back to the MATCH target group at compile time.'))
			]));
		} else {
			children.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, [
				E('span', {}, _('Loaded policy groups: ') + this.groups.length + _('; MATCH target group: ') + (this.matchTarget || _('Not detected')))
			]));
		}

		children.push(this.buildSummary());
		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Override Rules')),
			this.buildTable()
		]));
		children.push(this.buildAddForm());

		return E('div', {}, children);
	},

	buildContent: function() {
		var self = this;

		chordUI.ensureStyles();

		var tabsEl = chordUI.tabs([
			{ key: 'overrides', label: _('My Top Overrides'), content: this.buildOverridesPane() },
			{ key: 'preview', label: _('Effective Rule Preview'), content: this.buildPreviewPane() }
		], this.activeTab, function(key) {
			self.activeTab = key;
			if (key === 'preview' && !self.previewState.loaded && !self.previewState.loading)
				self.loadPreview();
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Top Overrides')),
			E('div', { 'class': 'cbi-map-descr' },
				_('PassWall-style top overrides. Rules are injected at the top of the config during compile, ahead of built-in rules: Allow exempts adblock and routes normally; Direct forces real-ip direct; Proxy forces fake-ip proxy ahead of geosite_cn; Block forces real-ip to hit the DNS reject policy.')),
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
		this.initState(data || {});
		this.root = E('div', { 'class': 'chord-overrides-view' });
		this.root.appendChild(this.buildContent());
		return this.root;
	},

	rerender: function() {
		if (!this.root)
			return;
		while (this.root.firstChild)
			this.root.removeChild(this.root.firstChild);
		this.root.appendChild(this.buildContent());
		if (this.activeTab === 'preview' && !this.previewState.loaded && !this.previewState.loading)
			this.loadPreview();
	},

	validateRows: function() {
		for (var i = 0; i < this.rows.length; i++) {
			var row = this.rows[i];
			row.domain = trim(row.domain);
			if (!row.domain)
				return Promise.reject(new Error(_('Override domain cannot be empty.')));
			if (ACTIONS.indexOf(row.action) < 0)
				return Promise.reject(new Error(_('Invalid override action: ') + row.action));
			row.target_group = row.action === 'proxy' ? trim(row.target_group) : '';
		}
		return Promise.resolve();
	},

	saveSettings: function() {
		var self = this;
		return this.validateRows().then(function() {
			var existing = sectionsOfType('override').map(sectionName).filter(function(n) { return n.length > 0; });
			var kept = {};

			self.rows.forEach(function(row) {
				var sec;
				if (row.section && existing.indexOf(row.section) >= 0) {
					sec = row.section;
				} else {
					sec = uci.add('chord', 'override');
					row.section = sec;
				}
				kept[sec] = true;

				uci.set('chord', sec, 'action', row.action);
				uci.set('chord', sec, 'domain', row.domain);

				var currentTarget = uci.get('chord', sec, 'target_group');
				if (row.action === 'proxy' && row.target_group) {
					uci.set('chord', sec, 'target_group', row.target_group);
				} else if (currentTarget != null && currentTarget !== '') {
					uci.unset('chord', sec, 'target_group');
				}
			});

			existing.forEach(function(sec) {
				if (!kept[sec])
					uci.remove('chord', sec);
			});

			return uci.save();
		});
	},

	reloadFromUci: function() {
		var self = this;
		var profile = trim(uci.get('chord', 'global', 'profile'));

		if (typeof uci.unload === 'function')
			uci.unload('chord');

		return Promise.all([
			uci.load('chord'),
			(profile ? callListGroupsProfile(profile) : callListGroups()).then(function(raw) {
				var res = unwrapResult(raw);
				if (res && res.ok === false)
					throw new Error(res.error || _('Unable to read policy groups'));
				res = res || {};
				return {
					groups: Array.isArray(res.groups) ? res.groups.map(function(g) { return trim(g); }).filter(function(g) { return g.length > 0; }) : [],
					match_target: trim(res.match_target),
					rule_providers: Array.isArray(res.rule_providers) ? res.rule_providers.map(function(p) { return trim(p); }).filter(function(p) { return p.length > 0; }) : [],
					error: null
				};
			}).catch(function(e) {
				return { groups: [], match_target: '', rule_providers: [], error: errText(e) };
			})
		]).then(function(res) {
			self.rows = readOverrides();
			self.groupsData = res[1];
			self.groups = self.groupsData.groups || [];
			self.matchTarget = self.groupsData.match_target || '';
			if (self.previewState) {
				self.previewState.loaded = false;
				self.previewState.rows = [];
				self.previewState.error = null;
			}
			self.rerender();
		});
	},

	handleSave: function() {
		var self = this;
		return this.saveSettings().then(function() {
			return self.reloadFromUci();
		}).then(function() {
			ui.addNotification(null, E('p', {}, _('Top override rules saved.')), 'info');
		}).catch(notifyError);
	},

	handleSaveApply: function(ev, mode) {
		var self = this;
		return this.saveSettings().then(function() {
			return ui.changes.apply(mode == '0');
		}).then(function() {
			return self.reloadFromUci();
		}).catch(notifyError);
	},

	handleReset: function() {
		var self = this;
		if (typeof uci.revert === 'function') {
			return uci.revert('chord').then(function() {
				return self.reloadFromUci();
			}).then(function() {
				ui.addNotification(null, E('p', {}, _('Unsaved changes discarded.')), 'info');
			}).catch(notifyError);
		}
		window.location.reload();
		return Promise.resolve();
	}
});
