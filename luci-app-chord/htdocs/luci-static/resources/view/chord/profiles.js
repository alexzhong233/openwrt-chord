'use strict';

'require view';
'require ui';
'require rpc';
'require uci';
'require chord.ui as chordUI';

var callListProfiles = rpc.declare({
	object: 'luci.chord',
	method: 'list_profiles'
});

var callGetProfile = rpc.declare({
	object: 'luci.chord',
	method: 'get_profile',
	params: ['name']
});

var callSaveProfile = rpc.declare({
	object: 'luci.chord',
	method: 'save_profile',
	params: ['name', 'content']
});

var callDeleteProfile = rpc.declare({
	object: 'luci.chord',
	method: 'delete_profile',
	params: ['name']
});

var callUpdateSubscription = rpc.declare({
	object: 'luci.chord',
	method: 'update_subscription',
	params: ['section'],
	timeout: 180
});

var callListGroupsProfile = rpc.declare({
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

function notifyError(e) {
	ui.addNotification(null, E('p', {}, _('Operation failed: ') + errText(e)), 'error');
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

function isValidProfileName(name) {
	var s = trim(name);
	return /^[A-Za-z0-9._-]+\.yaml$/.test(s) && s.indexOf('..') < 0 && s.length <= 128;
}

function validateYamlLocal(text) {
	var errors = [];
	var content = String(text == null ? '' : text);
	if (!trim(content)) {
		errors.push(_('YAML content cannot be empty.'));
		return errors;
	}
	if (/\t/.test(content))
		errors.push(_('YAML indentation cannot contain tabs; use spaces.'));
	if (!/^[A-Za-z0-9_.-]+\s*:/m.test(content))
		errors.push(_('No top-level YAML key detected; check the YAML format.'));
	return errors;
}

function suggestProfileName(raw) {
	var base = String(raw || '').split(/[\\/]/).pop();
	base = base.replace(/[^A-Za-z0-9._-]/g, '_');
	if (/\.ya?ml$/i.test(base))
		base = base.replace(/\.ya?ml$/i, '.yaml');
	else
		base = base + '.yaml';
	if (base.length > 128)
		base = base.slice(0, 123) + '.yaml';
	if (!isValidProfileName(base))
		base = 'profile.yaml';
	return base;
}

function formatSize(size) {
	var n = Number(size);
	if (!isFinite(n) || n < 0)
		return '—';
	if (n < 1024)
		return n + ' B';
	if (n < 1024 * 1024)
		return (n / 1024).toFixed(1) + ' KiB';
	return (n / (1024 * 1024)).toFixed(2) + ' MiB';
}

function formatMtime(mtime) {
	var n = Number(mtime);
	if (!isFinite(n) || n <= 0)
		return '—';
	if (n > 1e12)
		n = n / 1000;
	var d = new Date(n * 1000);
	if (isNaN(d.getTime()))
		return String(mtime);
	function pad(x) { return x < 10 ? '0' + x : String(x); }
	return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
		' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function formatLastUpdate(v) {
	if (!v)
		return '—';
	var s = trim(v);
	if (/^\d+$/.test(s))
		return formatMtime(parseInt(s, 10));
	return s;
}

function normalizeProfileList(raw) {
	var res = unwrapResult(raw);
	var arr = Array.isArray(res) ? res :
		(res && Array.isArray(res.profiles) ? res.profiles :
		(res && Array.isArray(res.items) ? res.items :
		(res && Array.isArray(res.list) ? res.list : [])));
	var out = [];
	arr.forEach(function(p) {
		if (!p || typeof p !== 'object')
			return;
		var name = trim(p.name || p.file || p.filename || p.profile);
		if (!name)
			return;
		out.push({
			name: name,
			size: p.size != null ? Number(p.size) : null,
			mtime: p.mtime != null ? Number(p.mtime) : (p.modified != null ? Number(p.modified) : null),
			active: !!p.active
		});
	});
	return out;
}

function readSubscriptions() {
	var subs = [];
	sectionsOfType('subscription').forEach(function(sec, idx) {
		subs.push({
			_key: 'sub-' + idx,
			section: sectionName(sec),
			enabled: toBool(sec.enabled, true),
			url: trim(sec.url || sec.subscription_url || sec.link || sec.url),
			profile: trim(sec.profile || sec.target_profile || sec.target || sec.name),
			interval_hours: trim(sec.interval_hours || sec.update_interval_hours) || '24',
			user_agent: trim(sec.user_agent) || 'clash.meta',
			last_update: sec.last_update || sec.last_updated || ''
		});
	});
	return subs;
}

function subscriptionDisplayName(sub) {
	if (!sub)
		return '';
	return trim(sub.profile) || trim(sub.section) || _('Unnamed Subscription');
}

function loadProfilesResult() {
	return callListProfiles().then(function(raw) {
		return { profiles: normalizeProfileList(raw), error: null };
	}).catch(function(e) {
		return { profiles: [], error: errText(e) };
	});
}

function validateWithServer(name) {
	return callListGroupsProfile(name).then(function(raw) {
		var res = unwrapResult(raw);
		if (res && res.ok === false)
			throw new Error(res.error || _('YAML validation failed'));
		res = res || {};
		return {
			groups: Array.isArray(res.groups) ? res.groups : [],
			match_target: trim(res.match_target)
		};
	});
}

function readFileText(file) {
	return new Promise(function(resolve, reject) {
		var reader = new FileReader();
		reader.onload = function() { resolve(String(reader.result || '')); };
		reader.onerror = function() { reject(new Error(_('Failed to read file.'))); };
		reader.readAsText(file);
	});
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
		return Promise.all([
			uci.load('chord'),
			loadProfilesResult()
		]).then(function(res) {
			var activeSetting = trim(uci.get('chord', 'global', 'profile'));
			return {
				profiles: res[1].profiles,
				profilesError: res[1].error,
				activeSetting: activeSetting,
				subs: readSubscriptions()
			};
		});
	},

	initState: function(data) {
		data = data || {};
		this.profiles = data.profiles || [];
		this.profilesError = data.profilesError || null;
		this.activeSetting = data.activeSetting || '';
		this.subs = data.subs || [];
		this._pulling = false;
	},

	isActiveProfile: function(name) {
		if (!this.activeSetting)
			return false;
		return this.activeSetting === name ||
			this.activeSetting + '.yaml' === name ||
			this.activeSetting === name.replace(/\.yaml$/, '');
	},

	reloadUci: function() {
		var self = this;
		if (typeof uci.unload === 'function')
			uci.unload('chord');
		return uci.load('chord').then(function() {
			self.activeSetting = trim(uci.get('chord', 'global', 'profile'));
			self.subs = readSubscriptions();
			self.renderSubs();
			self.renderProfiles();
		});
	},

	loadEditorContent: function(name) {
		return callGetProfile(name).then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Failed to read profile'));
			if (typeof res === 'string')
				return res;
			if (res && typeof res.content === 'string')
				return res.content;
			if (res && typeof res.data === 'string')
				return res.data;
			return '';
		});
	},

	openEditor: function(name) {
		var self = this;
		if (!name) {
			this.showEditorModal(null, '');
			return;
		}
		this.loadEditorContent(name).then(function(content) {
			self.showEditorModal(name, content);
		}).catch(notifyError);
	},

	showEditorModal: function(profileName, initialContent) {
		var self = this;
		var isNew = !profileName;

		var nameInput = null;
		var nameNode;
		if (isNew) {
			nameInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width: 100%; max-width: 240px; box-sizing: border-box; font-family: monospace;',
				'placeholder': _('example.yaml')
			});
			nameNode = nameInput;
		} else {
			nameNode = E('code', {}, profileName);
		}

		var textarea = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': '20',
			'spellcheck': 'false',
			'style': 'width: 100%; max-width: 100%; box-sizing: border-box; min-height: 420px; font-family: monospace; white-space: pre;'
		}, initialContent || '');

		var resultBox = E('div', { 'style': 'margin-top: 8px;' });

		function setResult(type, text) {
			clearNode(resultBox);
			var color = type === 'error' ? '#c62828' : (type === 'success' ? '#2e7d32' : 'inherit');
			resultBox.appendChild(E('div', {
				'style': 'padding: 6px 10px; border-left: 4px solid ' + color + '; word-break: break-word;'
			}, text));
		}

		function currentName() {
			return isNew ? trim(nameInput.value) : profileName;
		}

		var validateBtn = E('button', {
			'class': 'btn cbi-button',
			'click': function() {
				var name = currentName();
				var errors = validateYamlLocal(textarea.value);
				if (errors.length) {
					setResult('error', errors.join(' '));
					return;
				}
				if (!isValidProfileName(name)) {
					setResult('error', _('Profile file name must end with .yaml and contain only letters, digits, dots, underscores, and hyphens.'));
					return;
				}
				if (isNew || textarea.value !== initialContent) {
					setResult('info', _('Local basic validation passed. Full YAML parsing validation runs on the backend after saving.'));
					return;
				}
				validateBtn.disabled = true;
				setResult('info', _('Validating YAML...'));
				validateWithServer(name).then(function(info) {
					setResult('success', _('YAML valid: policy group count ') + info.groups.length +
						(info.match_target ? _(', MATCH target group: ') + info.match_target : ''));
				}).catch(function(e) {
					setResult('error', _('YAML validation failed: ') + errText(e));
				}).then(function() {
					validateBtn.disabled = false;
				});
			}
		}, _('Validate YAML'));

		var saveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				var name = currentName();
				var errors = validateYamlLocal(textarea.value);
				if (!isValidProfileName(name)) {
					setResult('error', _('Profile file name must end with .yaml and contain only letters, digits, dots, underscores, and hyphens.'));
					return;
				}
				if (errors.length) {
					setResult('error', errors.join(' '));
					return;
				}

				saveBtn.disabled = true;
				validateBtn.disabled = true;
				callSaveProfile(name, textarea.value).then(function(raw) {
					var res = unwrapResult(raw);
					if (res && res.ok === false)
						throw new Error(res.error || _('Save failed'));
					ui.hideModal();
					ui.addNotification(null, E('p', {}, _('Profile saved: ') + name), 'success');
					return validateWithServer(name).then(function(info) {
						ui.addNotification(null, E('p', {}, _('YAML valid: ') + name + _('; policy group count: ') + info.groups.length), 'success');
					}).catch(function(e) {
						ui.addNotification(null, E('p', {}, _('Profile saved, but YAML validation failed: ') + errText(e)), 'warning');
					}).then(function() {
						return self.refreshProfiles();
					});
				}).catch(function(e) {
					setResult('error', _('Save failed: ') + errText(e));
					saveBtn.disabled = false;
					validateBtn.disabled = false;
				});
			}
		}, _('Save'));

		ui.showModal(isNew ? _('New Profile') : _('Edit Profile'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Profile File Name')),
				E('div', { 'class': 'cbi-value-field' }, [
					nameNode,
					E('div', { 'class': 'cbi-value-description' },
						_('Saved to /etc/chord/profiles/; letters, digits, dots, underscores, and hyphens only, ending with .yaml.'))
				])
			]),
			E('div', { 'style': 'margin-top: 8px;' }, textarea),
			resultBox,
			E('div', { 'class': 'right', 'style': 'margin-top: 1em; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;' }, [
				E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); } }, _('Cancel')),
				validateBtn,
				saveBtn
			])
		]);
	},

	showUploadModal: function() {
		var self = this;

		var fileInput = E('input', {
			'type': 'file',
			'accept': '.yaml,.yml',
			'style': 'display: none;'
		});

		var nameInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('example.yaml')
		});

		var fileLabel = E('span', { 'class': 'chord-muted' }, _('No file selected'));

		var chooseBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { fileInput.click(); }
		}, _('Choose File'));

		fileInput.addEventListener('change', function() {
			var file = fileInput.files && fileInput.files[0];
			fileLabel.textContent = file ? file.name : _('No file selected');
			if (file && !trim(nameInput.value))
				nameInput.value = suggestProfileName(file.name);
		});

		var resultBox = E('div', { 'style': 'margin-top: 8px;' });

		function setResult(type, text) {
			clearNode(resultBox);
			var color = type === 'error' ? '#c62828' : (type === 'success' ? '#2e7d32' : 'inherit');
			resultBox.appendChild(E('div', {
				'style': 'padding: 6px 10px; border-left: 4px solid ' + color + '; word-break: break-word;'
			}, text));
		}

		var uploadBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				var file = fileInput.files && fileInput.files[0];
				var name = trim(nameInput.value);
				if (!file) {
					setResult('error', _('Select a YAML file to upload.'));
					return;
				}
				if (!isValidProfileName(name)) {
					setResult('error', _('Profile file name must end with .yaml and contain only letters, digits, dots, underscores, and hyphens.'));
					return;
				}

				uploadBtn.disabled = true;
				setResult('info', _('Uploading...'));
				readFileText(file).then(function(content) {
					var errors = validateYamlLocal(content);
					if (errors.length)
						throw new Error(errors.join(' '));
					return callSaveProfile(name, content).then(function(raw) {
						var res = unwrapResult(raw);
						if (res && res.ok === false)
							throw new Error(res.error || _('Upload failed'));
					});
				}).then(function() {
					ui.hideModal();
					ui.addNotification(null, E('p', {}, _('Profile uploaded and saved: ') + name), 'success');
					return self.refreshProfiles().then(function() {
						return validateWithServer(name).then(function(info) {
							ui.addNotification(null, E('p', {}, _('YAML valid: ') + name + _('; policy group count: ') + info.groups.length), 'success');
						}).catch(function(e) {
							ui.addNotification(null, E('p', {}, _('Profile uploaded, but YAML validation failed: ') + errText(e)), 'warning');
						});
					});
				}).catch(function(e) {
					setResult('error', _('Upload failed: ') + errText(e));
					uploadBtn.disabled = false;
				});
			}
		}, _('Upload'));

		ui.showModal(_('Upload YAML Profile'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Select YAML File')),
				E('div', { 'class': 'cbi-value-field' }, [
					fileInput,
					E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
						chooseBtn,
						fileLabel
					])
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Target File Name')),
				E('div', { 'class': 'cbi-value-field' }, [
					nameInput,
					E('div', { 'class': 'cbi-value-description' },
						_('Letters, digits, dots, underscores, and hyphens only; must end with .yaml.'))
				])
			]),
			resultBox,
			E('div', { 'class': 'right', 'style': 'margin-top: 1em; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;' }, [
				E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); } }, _('Cancel')),
				uploadBtn
			])
		]);
	},

	refreshProfiles: function() {
		var self = this;
		return loadProfilesResult().then(function(res) {
			self.profiles = res.profiles;
			self.profilesError = res.error;
			self.renderProfiles();
		});
	},

	requestDeleteProfile: function(name) {
		var self = this;
		var active = this.isActiveProfile(name);
		var message = _('Delete profile: ') + name + _('? This action cannot be undone.') +
			(active ? _('  This is the active profile. After deleting it, switch to another profile in Overview and apply again.') : '');

		confirmModal(_('Delete Profile'), message, _('Delete'), 'cbi-button-remove', function() {
			return callDeleteProfile(name).then(function(raw) {
				var res = unwrapResult(raw);
				if (res && res.ok === false)
					throw new Error(res.error || _('Delete failed'));
				ui.addNotification(null, E('p', {}, _('Profile deleted: ') + name), 'success');
				return self.refreshProfiles();
			});
		});
	},

	validateNamedProfile: function(name, btn) {
		if (btn)
			btn.disabled = true;
		return validateWithServer(name).then(function(info) {
			ui.addNotification(null, E('p', {}, _('YAML valid: ') + name +
				_('; policy group count: ') + info.groups.length +
				(info.match_target ? _(', MATCH target group: ') + info.match_target : '')), 'success');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('YAML validation failed: ') + name + ' — ' + errText(e)), 'error');
		}).then(function() {
			if (btn)
				btn.disabled = false;
		});
	},

	renderProfiles: function() {
		if (!this.profilesBody)
			return;
		var self = this;
		var body = this.profilesBody;

		clearNode(body);

		if (this.profilesErrorBox) {
			clearNode(this.profilesErrorBox);
			if (this.profilesError) {
				this.profilesErrorBox.appendChild(E('div', {
					'style': 'padding: 8px 12px; border-left: 4px solid #d9534f; margin-bottom: 8px;'
				}, [
					E('span', {}, _('Unable to read profile list: ') + this.profilesError),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'style': 'padding: 2px 8px;',
						'click': function() { self.refreshProfiles(); }
					}, _('Retry'))
				]));
			}
		}

		if (!this.profiles.length) {
			body.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No profiles yet. Upload or create a YAML configuration.'))
			]));
			return;
		}

		this.profiles.forEach(function(profile) {
			var active = self.isActiveProfile(profile.name);

			var editBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding: 2px 8px;',
				'click': function() { self.openEditor(profile.name); }
			}, _('Edit'));

			var validateBtn = E('button', {
				'class': 'btn cbi-button',
				'style': 'padding: 2px 8px;',
				'click': function() { self.validateNamedProfile(profile.name, validateBtn); }
			}, _('Validate'));

			var deleteBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() { self.requestDeleteProfile(profile.name); }
			}, _('Delete'));

			body.appendChild(E('tr', {}, [
				E('td', { 'style': 'word-break: break-all;' }, E('code', {}, profile.name)),
				E('td', { 'style': 'white-space: nowrap;' }, formatSize(profile.size)),
				E('td', { 'style': 'white-space: nowrap;' }, formatMtime(profile.mtime)),
				E('td', { 'style': 'white-space: nowrap;' },
					chordUI.badge(active ? _('Active') : _('Inactive'), active ? 'allow' : 'neutral')),
				E('td', { 'style': 'white-space: nowrap;' }, E('div', {
					'style': 'display: flex; flex-wrap: wrap; gap: 4px;'
				}, [editBtn, validateBtn, deleteBtn]))
			]));
		});
	},

	validateSubscription: function(sub, isNew) {
		sub.url = trim(sub.url);
		sub.profile = trim(sub.profile);
		sub.interval_hours = trim(sub.interval_hours);

		if (!sub.url || !/^https?:\/\//i.test(sub.url) || /\s/.test(sub.url))
			return Promise.reject(new Error(_('Subscription URL must start with http:// or https:// and contain no whitespace.')));

		if (!sub.profile && sub.section)
			sub.profile = sub.section + '.yaml';

		if (!sub.profile || !isValidProfileName(sub.profile))
			return Promise.reject(new Error(_('Target profile file name must end with .yaml and contain only letters, digits, dots, underscores, and hyphens.')));

		if (!/^\d+$/.test(sub.interval_hours) || parseInt(sub.interval_hours, 10) < 1 || parseInt(sub.interval_hours, 10) > 8760)
			return Promise.reject(new Error(_('Scheduled update interval must be an integer from 1 to 8760 hours.')));

		return Promise.resolve();
	},

	showSubscriptionModal: function(sub) {
		var self = this;
		var isNew = !sub;
		var UA_PRESETS = ['clash.meta', 'mihomo', 'clash'];
		var savedUa = sub ? (trim(sub.user_agent) || 'clash.meta') : 'clash.meta';
		var state = {
			enabled: sub ? !!sub.enabled : true,
			url: sub ? (sub.url || '') : '',
			profile: sub ? (sub.profile || '') : '',
			interval_hours: sub ? (sub.interval_hours || '24') : '24',
			user_agent: savedUa
		};

		var urlInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 520px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('Subscription URL (http:// or https://)'),
			'value': state.url
		});
		urlInput.addEventListener('input', function() { state.url = urlInput.value; });

		var profileInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('example.yaml'),
			'value': state.profile
		});
		profileInput.addEventListener('input', function() { state.profile = profileInput.value; });

		var enabledCb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		enabledCb.checked = state.enabled;
		enabledCb.addEventListener('change', function() { state.enabled = enabledCb.checked; });

		var intervalInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 120px; box-sizing: border-box;',
			'min': '1',
			'max': '8760',
			'value': state.interval_hours
		});
		intervalInput.addEventListener('input', function() { state.interval_hours = intervalInput.value; });

		var isPresetUa = UA_PRESETS.indexOf(savedUa) >= 0;
		var uaSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box;'
		});
		UA_PRESETS.forEach(function(ua) {
			uaSelect.appendChild(E('option', { 'value': ua }, ua));
		});
		uaSelect.appendChild(E('option', { 'value': '__custom__' }, _('Custom...')));
		uaSelect.value = isPresetUa ? savedUa : '__custom__';

		var customUaInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 260px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('Custom User-Agent'),
			'value': isPresetUa ? '' : savedUa
		});
		var customUaWrap = E('div', {
			'style': 'margin-top: 6px; display: ' + (isPresetUa ? 'none' : 'block') + ';'
		}, customUaInput);

		uaSelect.addEventListener('change', function() {
			if (uaSelect.value === '__custom__') {
				customUaWrap.style.display = 'block';
				state.user_agent = trim(customUaInput.value);
			} else {
				customUaWrap.style.display = 'none';
				state.user_agent = uaSelect.value;
			}
		});
		customUaInput.addEventListener('input', function() {
			state.user_agent = customUaInput.value;
		});

		var resultBox = E('div', { 'style': 'margin-top: 8px;' });

		function setResult(text) {
			clearNode(resultBox);
			resultBox.appendChild(E('div', {
				'style': 'padding: 6px 10px; border-left: 4px solid #c62828; word-break: break-word;'
			}, text));
		}

		var saveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				var candidate = {
					section: sub ? sub.section : null,
					enabled: state.enabled,
					url: trim(state.url),
					profile: trim(state.profile),
					interval_hours: trim(state.interval_hours) || '24',
					user_agent: trim(state.user_agent) || 'clash.meta'
				};
				saveBtn.disabled = true;
				self.validateSubscription(candidate, isNew).then(function() {
					var sec = sub && sub.section ? sub.section : uci.add('chord', 'subscription');
					if (!sec)
						throw new Error(_('Failed to create a subscription section.'));
					uci.set('chord', sec, 'enabled', candidate.enabled ? '1' : '0');
					uci.set('chord', sec, 'url', candidate.url);
					uci.set('chord', sec, 'profile', candidate.profile);
					uci.set('chord', sec, 'interval_hours', candidate.interval_hours);
					uci.set('chord', sec, 'user_agent', candidate.user_agent);
					return uci.save().then(function() {
						return (ui.changes && typeof ui.changes.apply === 'function')
							? Promise.resolve(ui.changes.apply(true))
							: Promise.resolve();
					}).then(function() {
						ui.hideModal();
						ui.addNotification(null, E('p', {},
							isNew ? (_('Subscription added: ') + candidate.profile) : (_('Subscription saved: ') + candidate.profile)), 'success');
						return self.reloadUci();
					});
				}).catch(function(e) {
					setResult(_('Failed to save subscription: ') + errText(e));
					saveBtn.disabled = false;
				});
			}
		}, _('Save'));

		ui.showModal(isNew ? _('Add Subscription') : _('Edit Subscription'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Name')),
				E('div', { 'class': 'cbi-value-field' }, [
					profileInput,
					E('div', { 'class': 'cbi-value-description' },
						_('Target profile file name in /etc/chord/profiles/; must end with .yaml.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('URL')),
				E('div', { 'class': 'cbi-value-field' }, urlInput)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('User-Agent')),
				E('div', { 'class': 'cbi-value-field' }, [
					uaSelect,
					customUaWrap,
					E('div', { 'class': 'cbi-value-description' },
						_('User-Agent sent when downloading the subscription. Some providers block generic UAs; choose a preset or enter a custom value.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Auto Update')),
				E('div', { 'class': 'cbi-value-field' }, [
					E('label', { 'style': 'display: inline-flex; align-items: center; gap: 6px;' }, [
						enabledCb,
						' ',
						_('Enable scheduled auto update')
					]),
					E('div', { 'class': 'cbi-value-description' }, _('Automatically pull this subscription on schedule.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Update Interval (hours)')),
				E('div', { 'class': 'cbi-value-field' }, [
					intervalInput,
					E('div', { 'class': 'cbi-value-description' }, _('Allowed range: 1-8760 hours.'))
				])
			]),
			resultBox,
			E('div', { 'class': 'right', 'style': 'margin-top: 1em; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;' }, [
				E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); } }, _('Cancel')),
				saveBtn
			])
		]);
	},

	updateSubscription: function(sub, btn) {
		var self = this;
		if (this._pulling)
			return;
		if (!sub || !sub.section) {
			ui.addNotification(null, E('p', {}, _('Cannot update this subscription because its section name is missing.')), 'error');
			return;
		}

		this._pulling = true;
		var original = btn ? btn.textContent : '';
		if (btn) {
			btn.disabled = true;
			btn.textContent = _('Updating...');
		}

		callUpdateSubscription(sub.section).then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Subscription update failed'));
			var msg = _('Subscription updated: ') + subscriptionDisplayName(sub);
			if (res && res.profile && res.profile !== sub.profile)
				msg += ' — ' + res.profile;
			ui.addNotification(null, E('p', {}, msg), 'success');
			return self.reloadUci().then(function() {
				return self.refreshProfiles();
			});
		}).catch(notifyError).then(function() {
			self._pulling = false;
			if (btn) {
				btn.disabled = false;
				btn.textContent = original;
			}
		});
	},

	requestDeleteSubscription: function(sub) {
		var self = this;
		var name = subscriptionDisplayName(sub);
		confirmModal(_('Delete Subscription'),
			_('Delete subscription: ') + name + _('? This action cannot be undone.'),
			_('Delete'), 'cbi-button-remove', function() {
				if (!sub || !sub.section)
					throw new Error(_('Cannot delete this subscription because its section name is missing.'));
				uci.remove('chord', sub.section);
				return uci.save().then(function() {
					return (ui.changes && typeof ui.changes.apply === 'function')
						? Promise.resolve(ui.changes.apply(true))
						: Promise.resolve();
				}).then(function() {
					ui.addNotification(null, E('p', {}, _('Subscription deleted: ') + name), 'success');
					return self.reloadUci();
				});
			});
	},

	renderSubs: function() {
		if (!this.subBody)
			return;
		var self = this;
		var body = this.subBody;

		clearNode(body);

		if (!this.subs.length) {
			body.appendChild(E('tr', {}, [
				E('td', { 'colspan': '5', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No subscriptions yet. Add a subscription URL to get started.'))
			]));
			return;
		}

		this.subs.forEach(function(sub) {
			var updateBtn = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'style': 'padding: 2px 8px;',
				'click': function() { self.updateSubscription(sub, updateBtn); }
			}, _('Update Now'));

			var editBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding: 2px 8px;',
				'click': function() { self.showSubscriptionModal(sub); }
			}, _('Edit'));

			var deleteBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() { self.requestDeleteSubscription(sub); }
			}, _('Delete'));

			var nameChildren = [ E('code', {}, subscriptionDisplayName(sub)) ];
			if (sub.section && sub.section !== subscriptionDisplayName(sub))
				nameChildren.push(E('div', { 'class': 'chord-muted' }, sub.section));
			var nameCell = E('td', { 'style': 'word-break: break-all;' }, nameChildren);

			var autoCell = E('td', { 'style': 'white-space: nowrap;' }, [
				chordUI.badge(sub.enabled ? _('Enabled') : _('Disabled'), sub.enabled ? 'allow' : 'neutral'),
				E('div', { 'class': 'chord-muted' },
					_('Every') + ' ' + sub.interval_hours + ' ' + _('hours'))
			]);

			body.appendChild(E('tr', {}, [
				nameCell,
				E('td', { 'style': 'word-break: break-all; font-family: monospace;' }, sub.url || '—'),
				E('td', { 'style': 'white-space: nowrap;' }, formatLastUpdate(sub.last_update)),
				autoCell,
				E('td', { 'style': 'white-space: nowrap;' }, E('div', {
					'style': 'display: flex; flex-wrap: wrap; gap: 4px;'
				}, [updateBtn, editBtn, deleteBtn]))
			]));
		});
	},

	buildLocalProfilesSection: function() {
		var self = this;

		this.profilesErrorBox = E('div', {});
		this.profilesBody = E('tbody', {});

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('Local Profiles')),
				E('div', { 'style': 'margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.showUploadModal(); }
					}, _('Upload .yaml')),
					E('button', {
						'class': 'btn cbi-button cbi-button-add',
						'click': function() { self.openEditor(null); }
					}, _('New Profile'))
				])
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Profiles are stored in /etc/chord/profiles/*.yaml and parsed read-only during compile, never rewritten in place.')),
			E('div', { 'class': 'chord-muted', 'style': 'margin: 4px 0 8px 0;' },
				_('Switch active profile in Overview')),
			this.profilesErrorBox,
			E('div', { 'style': 'overflow-x: auto;' }, E('table', {
				'class': 'table',
				'style': 'width: 100%; border-collapse: collapse;'
			}, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'text-align: left;' }, _('Name')),
					E('th', { 'style': 'text-align: left;' }, _('Size')),
					E('th', { 'style': 'text-align: left;' }, _('Modified')),
					E('th', { 'style': 'text-align: left;' }, _('Status')),
					E('th', { 'style': 'text-align: left;' }, _('Actions'))
				])),
				this.profilesBody
			]))
		]);
	},

	buildSubscriptionsSection: function() {
		var self = this;
		this.subBody = E('tbody', {});

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('Remote Subscriptions')),
				E('div', { 'style': 'margin-left: auto;' }, E('button', {
					'class': 'btn cbi-button cbi-button-add',
					'click': function() { self.showSubscriptionModal(null); }
				}, _('Add Subscription')))
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('The backend downloads subscriptions to a temp file, validates with concord, then atomically replaces the target profile; on failure the original profile is kept.')),
			E('div', { 'style': 'overflow-x: auto;' }, E('table', {
				'class': 'table',
				'style': 'width: 100%; border-collapse: collapse;'
			}, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'text-align: left;' }, _('Name')),
					E('th', { 'style': 'text-align: left;' }, _('URL')),
					E('th', { 'style': 'text-align: left;' }, _('Last Updated')),
					E('th', { 'style': 'text-align: left;' }, _('Auto Update')),
					E('th', { 'style': 'text-align: left;' }, _('Actions'))
				])),
				this.subBody
			]))
		]);
	},

	buildContent: function() {
		chordUI.ensureStyles();

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Profiles and Subscriptions')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Manage local YAML profiles and scheduled remote subscriptions from a single page.')),
			this.buildLocalProfilesSection(),
			this.buildSubscriptionsSection()
		]);
	},

	render: function(data) {
		this.initState(data);
		chordUI.ensureStyles();
		this.root = E('div', { 'class': 'chord-profiles-view' });
		this.root.appendChild(this.buildContent());
		this.renderProfiles();
		this.renderSubs();
		return this.root;
	}
});
