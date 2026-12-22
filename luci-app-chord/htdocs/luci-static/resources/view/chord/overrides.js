'use strict';

'require view';
'require ui';
'require rpc';
'require uci';

var callListGroups = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
});

var callListGroupsProfile = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
	params: ['profile'],
});

var ACTIONS = ['direct', 'proxy', 'block', 'allow'];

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
		E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, buttons)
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
		var sel = E('select', { 'class': 'cbi-input-select', 'style': 'width: 100%; min-width: 160px;' });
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
			'style': 'width: 100%; min-width: 140px;',
			'value': current || '',
			'placeholder': _('Enter target policy group name'),
			'disabled': disabled ? 'disabled' : null
		});
		input.addEventListener('input', function() { onInput(trim(input.value)); });
		input.addEventListener('change', function() { onInput(trim(input.value)); });
		return input;
	},

	buildTargetCell: function(row) {
		var self = this;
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

		var actionSel = E('select', { 'class': 'cbi-input-select' });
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
			'style': 'width: 100%; min-width: 180px; font-family: monospace;',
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
				return E('span', {
					'style': 'padding: 2px 10px; border: 1px solid rgba(128,128,128,0.4); border-radius: 12px; font-size: 90%;'
				}, actionLabel(a) + _(': ') + counts[a]);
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

		return E('table', { 'class': 'table', 'style': 'width: 100%; border-collapse: collapse;' }, [
			E('thead', {}, E('tr', {}, [
				E('th', { 'style': 'text-align: left;' }, _('Action')),
				E('th', { 'style': 'text-align: left;' }, _('Domain / Match condition')),
				E('th', { 'style': 'text-align: left;' }, _('Target Policy Group')),
				E('th', { 'style': 'text-align: left;' }, _('Status / Fallback')),
				E('th', { 'style': 'text-align: left;' }, _('Actions'))
			])),
			tbody
		]);
	},

	buildAddForm: function() {
		var self = this;
		var f = this.addForm;

		var actionSel = E('select', { 'class': 'cbi-input-select' });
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
			'style': 'width: 100%; min-width: 220px; font-family: monospace;',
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

	buildContent: function() {
		var self = this;
		var gd = this.groupsData;
		var children = [];

		children.push(E('h2', {}, _('Chord Top Overrides')));
		children.push(E('div', { 'class': 'cbi-map-descr' },
			_('PassWall-style top overrides. Rules are injected at the top of the config during compile, ahead of built-in rules: Allow exempts adblock and routes normally; Direct forces real-ip direct; Proxy forces fake-ip proxy ahead of geosite_cn; Block forces real-ip to hit the DNS reject policy.')));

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
				E('span', {}, _('Loaded policy groups: ') + this.groups.length + _('; MATCH target group: ') + (this.matchTarget || _('Not detected'))),
				this.groupsData.rule_providers.length
					? E('span', {}, _('; ') + _('Rule providers: ') + this.groupsData.rule_providers.join(', '))
					: ''
			]));
		}

		children.push(this.buildSummary());

		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Override Rules')),
			this.buildTable()
		]));

		children.push(this.buildAddForm());

		children.push(E('div', { 'class': 'cbi-section' }, [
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
		]));

		return E('div', { 'class': 'cbi-map' }, children);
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
