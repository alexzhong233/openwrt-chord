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
	    s === 'auto' || s === 'system' || s === 'profile_builtin' ||
	    s === 'profile-builtin' || s === 'system_default' || s === 'system-default')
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

function splitTopLevelCommas(text) {
	var s = String(text == null ? '' : text);
	var out = [];
	var cur = '';
	var depth = 0;
	for (var i = 0; i < s.length; i++) {
		var ch = s.charAt(i);
		if (ch === '(')
			depth++;
		else if (ch === ')' && depth > 0)
			depth--;
		if (ch === ',' && depth === 0) {
			out.push(trim(cur));
			cur = '';
		} else {
			cur += ch;
		}
	}
	if (trim(cur) !== '' || out.length === 0)
		out.push(trim(cur));
	return out;
}

function parseRoutingRuleString(raw) {
	var text = trim(raw);
	if (!text)
		return null;
	var parts = splitTopLevelCommas(text);
	var first = parts.length ? trim(parts[0]) : '';
	if (!first)
		return null;
	if (first.toUpperCase() === 'MATCH') {
		return {
			ruleType: 'MATCH',
			pattern: '',
			target: parts.length > 1 ? trim(parts[1]) : ''
		};
	}
	if (parts.length >= 3) {
		return {
			ruleType: first,
			pattern: trim(parts[1]),
			target: trim(parts[2])
		};
	}
	if (parts.length === 2) {
		return {
			ruleType: first,
			pattern: '',
			target: trim(parts[1])
		};
	}
	return {
		ruleType: first,
		pattern: trim(parts[0]),
		target: ''
	};
}

function pickField(obj, keys) {
	if (!obj || typeof obj !== 'object')
		return '';
	for (var i = 0; i < keys.length; i++) {
		var key = keys[i];
		if (!Object.prototype.hasOwnProperty.call(obj, key))
			continue;
		var val = obj[key];
		if (val == null)
			continue;
		if (Array.isArray(val))
			val = val.join(', ');
		else if (typeof val === 'object')
			val = JSON.stringify(val);
		else
			val = trim(val);
		if (val !== '')
			return val;
	}
	return '';
}

function sourceLabel(source) {
	if (source === 'user')
		return _('User Override');
	if (source === 'addon')
		return _('Addon');
	return _('Profile Built-in');
}

function targetVariant(target) {
	var t = trim(target).toLowerCase();
	if (t === 'direct' || t === 'pass' || t === 'direct-out')
		return 'direct';
	if (t === 'reject' || t === 'reject-drop' || t === 'block' ||
	    t === 'blocked' || t.indexOf('reject') === 0)
		return 'block';
	return 'proxy';
}

function normalizeRoutingRuleItem(item, overrides) {
	if (item == null)
		return null;
	var derived = { ruleType: '', pattern: '', target: '' };
	var explicitType = '';
	var explicitPattern = '';
	var explicitTarget = '';
	var sourceRaw = '';
	var source = '';

	if (typeof item === 'string') {
		var parsedStr = parseRoutingRuleString(item);
		if (!parsedStr)
			return null;
		derived = parsedStr;
	} else if (typeof item === 'object') {
		var rawCandidates = [item.raw, item.rule, item.line, item.text, item.rule_text, item.yaml];
		for (var r = 0; r < rawCandidates.length; r++) {
			if (typeof rawCandidates[r] === 'string' && trim(rawCandidates[r]) !== '') {
				var parsedRaw = parseRoutingRuleString(rawCandidates[r]);
				if (parsedRaw) {
					derived = parsedRaw;
					break;
				}
			}
		}
		explicitType = pickField(item, ['rule_type', 'ruleType', 'match_type', 'matchType', 'type', 'kind']);
		explicitPattern = pickField(item, ['pattern', 'condition', 'match', 'payload', 'domain', 'key']);
		explicitTarget = pickField(item, ['target', 'target_group', 'targetGroup', 'policy', 'group', 'outbound', 'value']);
		sourceRaw = pickField(item, ['source', 'origin', 'layer', 'category', 'from']);
		source = normalizeSourceValue(sourceRaw);
	} else {
		return null;
	}

	var ruleType = explicitType || derived.ruleType || '';
	var pattern = explicitPattern || derived.pattern || '';
	var target = explicitTarget || derived.target || '';
	if (!ruleType && !pattern && !target)
		return null;

	if (!source) {
		var userRule = pattern ? findUserOverride(pattern, overrides) : null;
		if (isAdblockHint(pattern + ' ' + target + ' ' + ruleType))
			source = 'addon';
		else if (userRule)
			source = 'user';
		else
			source = 'builtin';
	}

	return {
		source: source,
		ruleType: ruleType || '—',
		pattern: pattern || '—',
		target: target || '—'
	};
}

function legacyPreviewRows(rows) {
	var out = [];
	(Array.isArray(rows) ? rows : []).forEach(function(item) {
		if (!item || typeof item !== 'object')
			return;
		var stage = trim(item.stage);
		var action = trim(item.action);
		var ruleType = stage === 'fake_ip_filter' ? 'FAKE-IP-FILTER' :
			(stage === 'nameserver_policy' ? 'NAMESERVER-POLICY' :
			(stage === 'hosts' ? 'HOSTS' : (stage ? stage.toUpperCase() : (action ? action.toUpperCase() : 'RULE'))));
		var source = normalizeSourceValue(item.source);
		out.push({
			source: source || 'builtin',
			ruleType: ruleType,
			pattern: trim(item.pattern) || '—',
			target: trim(item.target) || action || '—'
		});
	});
	return out;
}

function extractRoutingRulesPreview(preview, overrides) {
	if (!preview || typeof preview !== 'object')
		return { rows: [], fallback: false, hasData: false };

	var raw = preview.routing_rules_preview;
	if (raw == null)
		raw = preview.routingRulesPreview;
	if (raw == null)
		raw = preview.kernel_rules_preview;
	if (raw != null) {
		var list = [];
		if (Array.isArray(raw)) {
			list = raw;
		} else if (typeof raw === 'string') {
			list = raw.split(/\r?\n/).map(trim).filter(function(x) { return x.length > 0; });
		} else if (typeof raw === 'object') {
			list = Array.isArray(raw.rules) ? raw.rules :
				(Array.isArray(raw.items) ? raw.items :
				(Array.isArray(raw.rows) ? raw.rows :
				(Array.isArray(raw.entries) ? raw.entries : [raw])));
		}
		var rows = [];
		list.forEach(function(item) {
			var row = normalizeRoutingRuleItem(item, overrides);
			if (row)
				rows.push(row);
		});
		return { rows: rows, fallback: false, hasData: true };
	}

	if (Array.isArray(preview.rule_preview))
		return { rows: legacyPreviewRows(preview.rule_preview), fallback: true, hasData: true };

	if (Array.isArray(preview.rules)) {
		var fallbackRows = [];
		preview.rules.forEach(function(item) {
			var row = normalizeRoutingRuleItem(item, overrides);
			if (row)
				fallbackRows.push(row);
		});
		return { rows: fallbackRows, fallback: true, hasData: true };
	}

	return { rows: [], fallback: false, hasData: false };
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
			fallback: false,
			hasData: false,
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
					notify('warning', _('Enter at least one domain.'));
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
				E('div', { 'class': 'cbi-value-field' }, [
					actionSel,
					E('div', { 'class': 'cbi-value-description' },
						_('Overrides apply in both Fake-IP and Real-IP modes. Allow exempts the domain from DNS-level Adblock (including .mrs presets) and lets it follow normal routing; it is shared with Adblock\'s manual list, so you do not need to configure it twice. Direct forces a real IP and sends traffic direct. Proxy forces a fake IP and routes traffic through the proxy ahead of geosite_cn. Block returns a real IP so the DNS reject policy blocks the domain.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Domain / Match condition')),
				E('div', { 'class': 'cbi-value-field' }, [
					domainInput,
					E('div', { 'class': 'cbi-value-description' },
						_('Matching inspired by PassWall: domain.tld, full:domain.tld, domain:domain.tld, keyword:foo.'))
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
			var extracted = extractRoutingRulesPreview(preview, self.userOverrides());
			st.rows = extracted.rows.map(function(row, idx) {
				row.order = idx + 1;
				return row;
			});
			st.fallback = extracted.fallback;
			st.hasData = extracted.hasData;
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
			['user', _('User Override')],
			['addon', _('Addon')],
			['builtin', _('Profile Built-in')]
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

		function clearNode(node) {
			if (!node)
				return;
			while (node.firstChild)
				node.removeChild(node.firstChild);
		}
		clearNode(this.previewMetaBox);
		clearNode(this.previewTableWrap);
		clearNode(this.previewPagerBox);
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
				_('Select this tab or click Refresh Preview to compile and load the effective routing rules.')));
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

		if (st.fallback) {
			metaChildren.push(E('div', {
				'style': 'flex-basis: 100%; margin-top: 4px; opacity: 0.85;'
			}, _('routing_rules_preview is not provided by chord-helper; showing the legacy rule preview as a fallback.')));
		} else if (!st.hasData) {
			metaChildren.push(E('div', {
				'style': 'flex-basis: 100%; margin-top: 4px; opacity: 0.85;'
			}, _('No routing rules preview is available from chord-helper.')));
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
			var haystack = [
				row.order,
				row.ruleType,
				row.pattern,
				row.target,
				sourceLabel(row.source),
				row.source
			].join(' ').toLowerCase();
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
				E('td', { 'colspan': '5', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					st.hasData ? _('No matching routing rules.') : _('No routing rules preview available.'))
			]));
		} else {
			pageRows.forEach(function(row) {
				var rowClass;
				if (row.source === 'addon')
					rowClass = 'chord-row-addon';
				else if (row.source === 'builtin')
					rowClass = 'chord-row-builtin';
				else
					rowClass = 'chord-row-' + targetVariant(row.target);

				var sourceVariant = row.source === 'user' ? 'blue' :
					(row.source === 'addon' ? 'addon' : 'builtin');
				var tVariant = targetVariant(row.target);
				var targetBadgeVariant = tVariant === 'direct' ? 'direct' :
					(tVariant === 'block' ? 'block' : 'proxy');

				tbody.appendChild(E('tr', { 'class': rowClass }, [
					E('td', { 'style': 'white-space: nowrap; opacity: 0.75;' }, String(row.order)),
					E('td', { 'style': 'white-space: nowrap;' },
						chordUI.badge(sourceLabel(row.source), sourceVariant)),
					E('td', { 'style': 'font-family: monospace; white-space: nowrap;' }, row.ruleType || '—'),
					E('td', { 'style': 'font-family: monospace; word-break: break-all;' }, row.pattern || '—'),
					E('td', { 'style': 'white-space: nowrap;' },
						chordUI.badge(row.target || '—', targetBadgeVariant))
				]));
			});
		}

		this.previewTableWrap.appendChild(E('table', { 'class': 'table chord-compact-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, _('#')),
				E('th', {}, _('Source')),
				E('th', {}, _('Rule Type')),
				E('th', {}, _('Pattern')),
				E('th', {}, _('Target'))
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
			'placeholder': _('Search rule type, pattern, or target'),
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
				E('h3', { 'style': 'margin: 0;' }, _('Effective Kernel Routing Rules')),
				E('div', { 'style': 'margin-left: auto;' }, refreshBtn)
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Preview routing_rules_preview from preview_dns in the actual compiled YAML rules order. User overrides, addon rules, and profile built-in rules are color-coded and can be filtered, searched, and paged.')),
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

		children.push(E('div', {
			'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0;'
		}, [
			chordUI.badge(this.groups.length + ' ' + _('Policy Groups'), 'neutral'),
			chordUI.badge(_('Fallback Group: ') + (this.matchTarget || _('Not detected')),
				this.matchTarget ? 'ok' : 'warning')
		]));

		if (gd.error) {
			children.push(E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #d9534f;'
			}, [
				E('strong', {}, _('Unable to read policy group list: ')),
				' ',
				E('span', {}, gd.error),
				E('div', { 'style': 'margin-top: 4px; opacity: 0.85;' },
					_('You can still edit overrides, but target policy groups cannot be verified; missing groups fall back to the fallback group at compile time.'))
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
			{ key: 'overrides', label: _('Top Override Rules'), content: this.buildOverridesPane() },
			{ key: 'preview', label: _('Effective Kernel Routing Rules'), content: this.buildPreviewPane() }
		], this.activeTab, function(key) {
			self.activeTab = key;
			if (key === 'preview' && !self.previewState.loaded && !self.previewState.loading)
				self.loadPreview();
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Top Overrides')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Top overrides inspired by PassWall. Overrides work in both Fake-IP and Real-IP modes. Rules are injected at the top of the config during compile, ahead of built-in rules. Allow exempts the domain from DNS-level Adblock (including .mrs presets) and lets it follow normal routing; this list is shared with Adblock\'s manual list, so there is no need to configure it twice. Direct forces a real IP and sends traffic direct. Proxy forces a fake IP and routes traffic through the proxy ahead of geosite_cn. Block returns a real IP so the DNS reject policy blocks the domain.')),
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
			notify('info', _('Top override rules saved.'));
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
				notify('info', _('Unsaved changes discarded.'));
			}).catch(notifyError);
		}
		window.location.reload();
		return Promise.resolve();
	}
});
