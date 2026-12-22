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

var callServiceAction = rpc.declare({
	object: 'luci.chord',
	method: 'service_action',
	params: ['action'],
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
			url: trim(sec.url),
			profile: trim(sec.profile || sec.target_profile),
			interval_hours: trim(sec.interval_hours || sec.update_interval_hours) || '24',
			last_update: sec.last_update || sec.last_updated || ''
		});
	});
	return subs;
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
		this.newSub = { url: '', profile: '', interval_hours: '24' };
		this.upload = { file: null, name: '', fileName: '' };
		this.activeTab = this.activeTab || 'profiles';
		this._pulling = false;
	},

	isActiveProfile: function(name) {
		if (this.activeSetting) {
			return this.activeSetting === name ||
				this.activeSetting + '.yaml' === name ||
				this.activeSetting === name.replace(/\.yaml$/, '');
		}
		for (var i = 0; i < this.profiles.length; i++) {
			if (this.profiles[i].name === name)
				return !!this.profiles[i].active;
		}
		return false;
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
				'placeholder': 'example.yaml'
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
			while (resultBox.firstChild)
				resultBox.removeChild(resultBox.firstChild);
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

	refreshProfiles: function() {
		var self = this;
		return loadProfilesResult().then(function(res) {
			self.profiles = res.profiles;
			self.profilesError = res.error;
			self.renderProfiles();
		});
	},

	activateProfile: function(name, btn) {
		var self = this;
		if (btn)
			btn.disabled = true;

		uci.set('chord', 'global', 'profile', name);
		return uci.save().then(function() {
			self.activeSetting = name;
			return callServiceAction('reload').then(function(raw) {
				var res = unwrapResult(raw);
				if (res && res.ok === false)
					throw new Error(res.error || _('Service reload failed'));
				ui.addNotification(null, E('p', {}, _('Switched active profile: ') + name), 'success');
			}).catch(function(e) {
				ui.addNotification(null, E('p', {}, _('Profile switched, but service reload failed: ') + errText(e)), 'warning');
			});
		}).then(function() {
			return self.refreshProfiles();
		}).catch(function(e) {
			notifyError(e);
			if (btn)
				btn.disabled = false;
		});
	},

	requestDeleteProfile: function(name) {
		var self = this;
		var active = this.isActiveProfile(name);
		var message = _('Delete profile: ') + name + _('? This action cannot be undone.') +
			(active ? _('  This is the active profile. After deleting it, switch to another profile and apply again.') : '');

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

		while (body.firstChild)
			body.removeChild(body.firstChild);

		if (this.profilesErrorBox) {
			while (this.profilesErrorBox.firstChild)
				this.profilesErrorBox.removeChild(this.profilesErrorBox.firstChild);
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
				E('td', { 'colspan': '4', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No profiles yet. Upload or create a YAML configuration.'))
			]));
			return;
		}

		this.profiles.forEach(function(profile) {
			var active = self.isActiveProfile(profile.name);

			var activateBtn = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'style': 'padding: 2px 8px;',
				'disabled': active ? 'disabled' : null,
				'click': function() {
					if (active)
						return;
					self.activateProfile(profile.name, activateBtn);
				}
			}, active ? _('In Use') : _('Set Active'));

			var editBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding: 2px 8px;',
				'click': function() { self.openEditor(profile.name); }
			}, _('Edit'));

			var validateBtn = E('button', {
				'class': 'btn cbi-button',
				'style': 'padding: 2px 8px;',
				'click': function() { self.validateNamedProfile(profile.name, validateBtn); }
			}, _('Validate YAML'));

			var deleteBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() { self.requestDeleteProfile(profile.name); }
			}, _('Delete'));

			body.appendChild(E('tr', {}, [
				E('td', { 'style': 'word-break: break-all;' }, [
					E('code', {}, profile.name),
					' ',
					active ? chordUI.badge(_('Active'), 'allow') : ''
				]),
				E('td', { 'style': 'white-space: nowrap;' }, formatSize(profile.size)),
				E('td', { 'style': 'white-space: nowrap;' }, formatMtime(profile.mtime)),
				E('td', { 'style': 'white-space: nowrap;' }, E('div', {
					'style': 'display: flex; flex-wrap: wrap; gap: 4px;'
				}, [activateBtn, editBtn, validateBtn, deleteBtn]))
			]));
		});
	},

	buildUploadSection: function() {
		var self = this;

		var fileInput = E('input', {
			'type': 'file',
			'accept': '.yaml,.yml,.txt,.conf',
			'class': 'cbi-input-file'
		});

		var nameInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 240px; box-sizing: border-box; font-family: monospace;',
			'placeholder': 'example.yaml',
			'value': this.upload.name || ''
		});

		fileInput.addEventListener('change', function() {
			var file = fileInput.files && fileInput.files[0];
			if (!file)
				return;
			self.upload.file = file;
			self.upload.fileName = file.name;
			if (!trim(nameInput.value)) {
				self.upload.name = suggestProfileName(file.name);
				nameInput.value = self.upload.name;
			}
		});

		nameInput.addEventListener('input', function() {
			self.upload.name = nameInput.value;
		});

		var uploadBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				var file = self.upload.file || (fileInput.files && fileInput.files[0]);
				var name = trim(nameInput.value);
				if (!file) {
					ui.addNotification(null, E('p', {}, _('Select a YAML file to upload.')), 'warning');
					return;
				}
				if (!isValidProfileName(name)) {
					ui.addNotification(null, E('p', {}, _('Profile file name must end with .yaml and contain only letters, digits, dots, underscores, and hyphens.')), 'error');
					return;
				}

				var original = uploadBtn.textContent;
				uploadBtn.disabled = true;
				uploadBtn.textContent = _('Uploading...');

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
					self.upload.file = null;
					self.upload.name = '';
					self.upload.fileName = '';
					nameInput.value = '';
					fileInput.value = '';
					return self.refreshProfiles().then(function() {
						return validateWithServer(name).then(function(info) {
							ui.addNotification(null, E('p', {}, _('Profile uploaded and saved: ') + name + _('; policy group count: ') + info.groups.length), 'success');
						}).catch(function(e) {
							ui.addNotification(null, E('p', {}, _('Profile uploaded, but YAML validation failed: ') + errText(e)), 'warning');
						});
					});
				}).catch(function(e) {
					ui.addNotification(null, E('p', {}, _('Upload failed: ') + errText(e)), 'error');
				}).then(function() {
					uploadBtn.disabled = false;
					uploadBtn.textContent = original;
				});
			}
		}, _('Upload and Save'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Upload Profile')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Upload a YAML configuration to /etc/chord/profiles/. Content is first checked locally, then fully parsed and validated by the backend after saving; the original profile is never modified by the compile flow.')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Select YAML File')),
				E('div', { 'class': 'cbi-value-field' }, fileInput)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Target File Name')),
				E('div', { 'class': 'cbi-value-field' }, [
					nameInput,
					E('div', { 'class': 'cbi-value-description' },
						_('Letters, digits, dots, underscores, and hyphens only; must end with .yaml.'))
				])
			]),
			E('div', { 'style': 'margin-top: 8px;' }, uploadBtn)
		]);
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

	validateSubscriptions: function() {
		var chain = Promise.resolve();
		var self = this;
		this.subs.forEach(function(sub) {
			chain = chain.then(function() {
				return self.validateSubscription(sub, !sub.section);
			});
		});
		return chain;
	},

	saveSettings: function() {
		var self = this;
		return this.validateSubscriptions().then(function() {
			var existing = sectionsOfType('subscription').map(sectionName).filter(function(n) { return n.length > 0; });
			var kept = {};

			self.subs.forEach(function(sub) {
				var sec;
				if (sub.section && existing.indexOf(sub.section) >= 0) {
					sec = sub.section;
				} else {
					sec = uci.add('chord', 'subscription');
					sub.section = sec;
				}
				kept[sec] = true;

				uci.set('chord', sec, 'enabled', sub.enabled ? '1' : '0');
				uci.set('chord', sec, 'url', sub.url);
				uci.set('chord', sec, 'profile', sub.profile);
				uci.set('chord', sec, 'interval_hours', sub.interval_hours);
			});

			existing.forEach(function(sec) {
				if (!kept[sec])
					uci.remove('chord', sec);
			});

			return uci.save();
		});
	},

	pullSubscription: function(sub, btn) {
		var self = this;
		if (this._pulling)
			return;
		this._pulling = true;
		var original = btn ? btn.textContent : '';
		if (btn) {
			btn.disabled = true;
			btn.textContent = _('Pulling...');
		}

		this.saveSettings().then(function() {
			return callUpdateSubscription(sub.section);
		}).then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('Subscription update failed'));
			var msg = _('Subscription updated: ') + (sub.profile || sub.section);
			if (res && res.message)
				msg += ' — ' + String(res.message);
			ui.addNotification(null, E('p', {}, msg), 'success');
			if (typeof uci.unload === 'function')
				uci.unload('chord');
			return uci.load('chord').then(function() {
				self.activeSetting = trim(uci.get('chord', 'global', 'profile'));
				self.subs = readSubscriptions();
				self.renderSubs();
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

	renderSubs: function() {
		if (!this.subBody)
			return;
		var self = this;
		var body = this.subBody;

		while (body.firstChild)
			body.removeChild(body.firstChild);

		if (!this.subs.length) {
			body.appendChild(E('tr', {}, [
				E('td', { 'colspan': '6', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('No subscriptions yet. Add a subscription URL below.'))
			]));
			return;
		}

		this.subs.forEach(function(sub) {
			var enabledCb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
			enabledCb.checked = !!sub.enabled;
			enabledCb.addEventListener('change', function() { sub.enabled = enabledCb.checked; });

			var urlInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width: 100%; max-width: 420px; box-sizing: border-box; font-family: monospace;',
				'value': sub.url || ''
			});
			urlInput.addEventListener('input', function() { sub.url = urlInput.value; });
			urlInput.addEventListener('change', function() { sub.url = urlInput.value; });

			var profileInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width: 100%; max-width: 240px; box-sizing: border-box; font-family: monospace;',
				'placeholder': 'example.yaml',
				'value': sub.profile || ''
			});
			profileInput.addEventListener('input', function() { sub.profile = profileInput.value; });
			profileInput.addEventListener('change', function() { sub.profile = profileInput.value; });

			var intervalInput = E('input', {
				'type': 'number',
				'class': 'cbi-input-text',
				'style': 'width: 100%; max-width: 110px; box-sizing: border-box;',
				'min': '1',
				'max': '8760',
				'value': sub.interval_hours || '24'
			});
			intervalInput.addEventListener('input', function() { sub.interval_hours = intervalInput.value; });
			intervalInput.addEventListener('change', function() { sub.interval_hours = intervalInput.value; });

			var pullBtn = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'style': 'padding: 2px 8px;',
				'click': function() { self.pullSubscription(sub, pullBtn); }
			}, _('Pull Now'));

			var removeBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() {
					var idx = self.subs.indexOf(sub);
					if (idx >= 0)
						self.subs.splice(idx, 1);
					self.renderSubs();
				}
			}, _('Delete'));

			body.appendChild(E('tr', {}, [
				E('td', { 'style': 'vertical-align: top;' }, enabledCb),
				E('td', { 'style': 'vertical-align: top;' }, urlInput),
				E('td', { 'style': 'vertical-align: top;' }, profileInput),
				E('td', { 'style': 'vertical-align: top;' }, intervalInput),
				E('td', { 'style': 'vertical-align: top; white-space: nowrap;' }, formatLastUpdate(sub.last_update)),
				E('td', { 'style': 'vertical-align: top; white-space: nowrap;' }, E('div', {
					'style': 'display: flex; flex-wrap: wrap; gap: 4px;'
				}, [pullBtn, removeBtn]))
			]));
		});
	},

	buildSubsSection: function() {
		var self = this;

		this.subBody = E('tbody', {});

		var newUrlInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 420px; box-sizing: border-box; font-family: monospace;',
			'placeholder': _('Subscription URL (http:// or https://)'),
			'value': this.newSub.url || ''
		});
		newUrlInput.addEventListener('input', function() { self.newSub.url = newUrlInput.value; });

		var newProfileInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 240px; box-sizing: border-box; font-family: monospace;',
			'placeholder': 'example.yaml',
			'value': this.newSub.profile || ''
		});
		newProfileInput.addEventListener('input', function() { self.newSub.profile = newProfileInput.value; });

		var newIntervalInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'style': 'width: 100%; max-width: 110px; box-sizing: border-box;',
			'min': '1',
			'max': '8760',
			'value': this.newSub.interval_hours || '24'
		});
		newIntervalInput.addEventListener('input', function() { self.newSub.interval_hours = newIntervalInput.value; });

		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-add',
			'click': function() {
				var sub = {
					_key: 'new-' + Date.now(),
					section: null,
					enabled: true,
					url: trim(self.newSub.url),
					profile: trim(self.newSub.profile),
					interval_hours: trim(self.newSub.interval_hours) || '24',
					last_update: ''
				};
				self.validateSubscription(sub, true).then(function() {
					self.subs.push(sub);
					self.newSub = { url: '', profile: '', interval_hours: '24' };
					newUrlInput.value = '';
					newProfileInput.value = '';
					newIntervalInput.value = '24';
					self.renderSubs();
					ui.addNotification(null, E('p', {}, _('Subscription added; click "Save & Apply" to take effect.')), 'info');
				}).catch(function(e) {
					ui.addNotification(null, E('p', {}, _('Failed to add subscription: ') + errText(e)), 'error');
				});
			}
		}, _('Add Subscription'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Scheduled Subscription Updates and Manual Pull')),
			E('div', { 'class': 'cbi-map-descr' },
				_('The backend downloads subscriptions to a temp file, validates with concord, then atomically replaces the target profile; on failure the original profile is kept. After saving, updates run on schedule, and any subscription can be pulled with "Pull Now".')),
			E('div', { 'style': 'overflow-x: auto;' }, E('table', {
				'class': 'table',
				'style': 'width: 100%; border-collapse: collapse;'
			}, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'text-align: left;' }, _('Enable')),
					E('th', { 'style': 'text-align: left;' }, _('Subscription URL')),
					E('th', { 'style': 'text-align: left;' }, _('Target Profile')),
					E('th', { 'style': 'text-align: left;' }, _('Interval (hours)')),
					E('th', { 'style': 'text-align: left;' }, _('Last Updated')),
					E('th', { 'style': 'text-align: left;' }, _('Actions'))
				])),
				this.subBody
			])),
			E('div', {
				'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px;'
			}, [newUrlInput, newProfileInput, newIntervalInput, addBtn]),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-top: 6px;' },
				_('New subscriptions are written to UCI only after saving; Pull Now saves current subscription settings first.'))
		]);
	},

	buildProfilesSection: function() {
		var self = this;

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
				E('h3', { 'style': 'margin: 0;' }, _('Profile List')),
				E('div', { 'style': 'margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-add',
						'click': function() { self.openEditor(null); }
					}, _('New Profile')),
					E('button', {
						'class': 'btn cbi-button',
						'click': function() {
							var btn = this;
							btn.disabled = true;
							self.refreshProfiles().then(function() { btn.disabled = false; });
						}
					}, _('Refresh'))
				])
			]),
			this.profilesErrorBox,
			E('div', { 'style': 'overflow-x: auto;' }, E('table', {
				'class': 'table',
				'style': 'width: 100%; border-collapse: collapse;'
			}, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'text-align: left;' }, _('Name')),
					E('th', { 'style': 'text-align: left;' }, _('Size')),
					E('th', { 'style': 'text-align: left;' }, _('Modified')),
					E('th', { 'style': 'text-align: left;' }, _('Actions'))
				])),
				this.profilesBody
			]))
		]);
	},

	buildContent: function() {
		var self = this;

		chordUI.ensureStyles();

		this.profilesErrorBox = E('div', {});
		this.profilesBody = E('tbody', {});

		var tabsEl = chordUI.tabs([
			{ key: 'profiles', label: _('Profiles'), content: this.buildProfilesSection() },
			{ key: 'subscriptions', label: _('Subscriptions'), content: this.buildSubsSection() },
			{ key: 'upload', label: _('Upload & Import'), content: this.buildUploadSection() }
		], this.activeTab, function(key) {
			self.activeTab = key;
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Profiles and Subscriptions')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Profiles are stored in /etc/chord/profiles/*.yaml and parsed read-only during compile, never rewritten in place. Switching profiles or saving subscriptions validates and hot-reloads the configuration.')),
			E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, [
				E('strong', {}, _('Active Profile: ')),
				' ',
				E('code', {}, this.activeSetting || _('(auto-selected)')),
				' ',
				E('span', { 'style': 'opacity: 0.75;' }, _('Total ') + this.profiles.length + _(' profiles'))
			]),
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
					}, _('Save Subscription Settings')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) { self.handleReset(ev); }
					}, _('Revert Changes'))
				])
			])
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
	},

	handleSave: function() {
		var self = this;
		return this.saveSettings().then(function() {
			ui.addNotification(null, E('p', {}, _('Subscription settings saved.')), 'info');
			self.renderSubs();
		}).catch(notifyError);
	},

	handleSaveApply: function(ev, mode) {
		return this.saveSettings().then(function() {
			return ui.changes.apply(mode == '0');
		}).catch(function(e) {
			notifyError(e);
			return Promise.resolve();
		});
	},

	handleReset: function() {
		window.location.reload();
		return Promise.resolve();
	}
});
