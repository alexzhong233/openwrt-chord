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

var callRuntimePreview = rpc.declare({
	object: 'luci.chord',
	method: 'runtime_preview',
	params: ['section', 'redact', 'include_nft', 'run_check'],
	expect: {}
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

function notify(type, msg) {
	var t = type || 'info';
	if (chordUI && typeof chordUI.notify === 'function') {
		chordUI.notify(t, msg);
		return;
	}
	if (ui && typeof ui.addTimeLimitedNotification === 'function') {
		ui.addTimeLimitedNotification(null, E('p', {}, msg), 5000, t);
		return;
	}
	ui.addNotification(null, E('p', {}, msg), t);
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

function preBlock(text, maxHeight) {
	return E('pre', {
		'style': 'max-height: ' + (maxHeight || 460) + 'px; overflow: auto; margin: 0; padding: 10px 12px; border: 1px solid rgba(128,128,128,0.3); border-radius: 6px; background: rgba(128,128,128,0.06); font-family: monospace; font-size: 92%; line-height: 1.4; white-space: pre;'
	}, String(text == null ? '' : text));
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
		this.activeTab = 'profiles';
		this._preview = null;
		this._previewLoaded = false;
		this._previewLoading = false;
		this._previewRequestId = 0;
		this._previewSection = '';
		this._previewRedact = true;
		this._nftLoaded = false;
		this._nftLoading = false;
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
					notify('success', _('Profile saved: ') + name);
					return validateWithServer(name).then(function(info) {
						notify('success', _('YAML valid: ') + name + _('; policy group count: ') + info.groups.length);
					}).catch(function(e) {
						notify('warning', _('Profile saved, but YAML validation failed: ') + errText(e));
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
					notify('success', _('Profile uploaded and saved: ') + name);
					return self.refreshProfiles().then(function() {
						return validateWithServer(name).then(function(info) {
							notify('success', _('YAML valid: ') + name + _('; policy group count: ') + info.groups.length);
						}).catch(function(e) {
							notify('warning', _('Profile uploaded, but YAML validation failed: ') + errText(e));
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
				notify('success', _('Profile deleted: ') + name);
				return self.refreshProfiles();
			});
		});
	},

	validateNamedProfile: function(name, btn) {
		if (btn)
			btn.disabled = true;
		return validateWithServer(name).then(function(info) {
			notify('success', _('YAML valid: ') + name +
				_('; policy group count: ') + info.groups.length +
				(info.match_target ? _(', MATCH target group: ') + info.match_target : ''));
		}).catch(function(e) {
			notify('error', _('YAML validation failed: ') + name + ' — ' + errText(e));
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
						notify('success', isNew ? (_('Subscription added: ') + candidate.profile) : (_('Subscription saved: ') + candidate.profile));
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
			notify('error', _('Cannot update this subscription because its section name is missing.'));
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
			notify('success', msg);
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
					notify('success', _('Subscription deleted: ') + name);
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

	buildPreviewTab: function() {
		var self = this;

		this.previewStatusBox = E('div', {
			'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;'
		}, [
			E('span', { 'class': 'chord-muted' }, _('Open this tab to load the runtime preview.'))
		]);

		this.previewSectionSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'max-width: 260px; width: 100%; box-sizing: border-box;'
		});
		this.previewSectionSelect.appendChild(E('option', { 'value': 'all' }, _('Full YAML (capped)')));
		this.previewSectionSelect.addEventListener('change', function() {
			self._previewSection = self.previewSectionSelect.value;
			self.loadPreview();
		});

		this.previewRedactCb = E('input', { 'type': 'checkbox', 'class': 'cbi-checkbox' });
		this.previewRedactCb.checked = true;
		this.previewRedactCb.addEventListener('change', function() {
			self._previewRedact = !!self.previewRedactCb.checked;
			self.loadPreview();
		});

		this.previewRefreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { self.loadPreview(); }
		}, _('Refresh'));

		this.previewCopyBtn = E('button', {
			'class': 'btn cbi-button',
			'click': function() { self.copyPreviewYaml(); }
		}, _('Copy YAML'));

		this.previewValidateBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() { self.loadPreview({ run_check: true }); }
		}, _('Validate (concord -t)'));

		this.previewCheckBox = E('div', { 'style': 'display: none; margin-bottom: 10px;' });

		var controls = E('div', {
			'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;'
		}, [
			E('label', { 'style': 'display: inline-flex; align-items: center; gap: 6px;' }, [
				_('Section') + ':',
				this.previewSectionSelect
			]),
			E('label', { 'style': 'display: inline-flex; align-items: center; gap: 6px;' }, [
				this.previewRedactCb,
				_('Redact secrets')
			]),
			this.previewRefreshBtn,
			this.previewCopyBtn,
			this.previewValidateBtn
		]);

		var topBar = E('div', {
			'style': 'padding: 10px 12px; border: 1px solid rgba(128,128,128,0.3); border-radius: 6px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 8px;'
		}, [
			this.previewStatusBox,
			controls
		]);

		this.previewYamlBox = E('div', {});
		this.previewOverridesBox = E('div', {});
		this.previewNftDropBox = E('div', {});

		this.previewNftBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() { self.loadActiveNft(); }
		}, _('Load Active nftables'));

		this.previewNftBox = E('div', {}, [
			E('span', { 'class': 'chord-muted' }, _('Click "Load Active nftables" to inspect the live inet chord table.'))
		]);

		return E('div', {}, [
			topBar,
			this.previewCheckBox,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', { 'style': 'margin: 0 0 6px 0;' }, _('Compiled YAML')),
				this.previewYamlBox
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', { 'style': 'margin: 0 0 6px 0;' }, _('Addon Injected Overlays (/etc/chord/overrides.d)')),
				this.previewOverridesBox
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', { 'style': 'margin: 0 0 6px 0;' }, _('Firewall Drop-ins (/etc/chord/nft.d)')),
				this.previewNftDropBox
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 6px;' }, [
					E('h3', { 'style': 'margin: 0;' }, _('Active nftables (inet chord)')),
					E('div', { 'style': 'margin-left: auto;' }, this.previewNftBtn)
				]),
				this.previewNftBox
			])
		]);
	},

	setPreviewBusy: function(busy) {
		var disabled = !!busy;
		if (this.previewRefreshBtn)
			this.previewRefreshBtn.disabled = disabled;
		if (this.previewValidateBtn)
			this.previewValidateBtn.disabled = disabled;
		if (this.previewSectionSelect)
			this.previewSectionSelect.disabled = disabled;
		if (this.previewRedactCb)
			this.previewRedactCb.disabled = disabled;
	},

	renderPreviewStatus: function(res) {
		clearNode(this.previewStatusBox);
		if (!res) {
			this.previewStatusBox.appendChild(E('span', { 'class': 'chord-muted' }, _('Preview not loaded.')));
			return;
		}
		var profileName = trim(res.active_profile);
		if (profileName)
			this.previewStatusBox.appendChild(chordUI.badge(_('Active Profile: ') + profileName, 'blue'));
		this.previewStatusBox.appendChild(chordUI.badge(
			res.active_config_exists ? _('Active Config') : _('No Active Config'),
			res.active_config_exists ? 'green' : 'red'));
		this.previewStatusBox.appendChild(E('code', { 'style': 'word-break: break-all;' },
			res.active_config_path || '—'));
		this.previewStatusBox.appendChild(chordUI.badge(_('Size: ') + formatSize(res.active_config_size), 'neutral'));
		this.previewStatusBox.appendChild(chordUI.badge(_('Modified: ') + formatMtime(res.active_config_mtime), 'neutral'));
		var linesText = String(res.total_lines != null ? res.total_lines : 0);
		if (res.file_total_lines != null && res.file_total_lines !== res.total_lines)
			linesText += ' / ' + res.file_total_lines;
		this.previewStatusBox.appendChild(chordUI.badge(_('Total lines: ') + linesText, 'neutral'));
	},

	populatePreviewSections: function(res) {
		var select = this.previewSectionSelect;
		clearNode(select);
		select.appendChild(E('option', { 'value': 'all' }, _('Full YAML (capped)')));

		var keys = [];
		var sections = Array.isArray(res.sections) ? res.sections : [];
		sections.forEach(function(s) {
			var key = typeof s === 'string' ? s : trim(s && (s.key || s.name || s.section));
			if (!key)
				return;
			keys.push(key);
			var label = key;
			if (s && s.lines != null)
				label += ' — ' + s.lines + ' ' + _('lines');
			select.appendChild(E('option', { 'value': key }, label));
		});

		var wanted = this._previewSection;
		if (wanted && wanted !== 'all' && keys.indexOf(wanted) < 0)
			wanted = '';
		if (!wanted)
			wanted = (res.section && (res.section === 'all' || keys.indexOf(res.section) >= 0)) ? res.section : 'all';
		if (!wanted)
			wanted = 'all';
		this._previewSection = wanted;
		select.value = wanted;
	},

	renderPreviewYaml: function(res) {
		clearNode(this.previewYamlBox);
		if (!res.active_config_exists) {
			this.previewYamlBox.appendChild(E('div', {
				'class': 'chord-muted',
				'style': 'margin-bottom: 8px;'
			}, _('No active compiled configuration found. Apply a profile first.')));
		}
		if (res.truncated) {
			this.previewYamlBox.appendChild(E('div', {
				'style': 'display: flex; align-items: center; gap: 8px; margin-bottom: 8px;'
			}, [
				chordUI.badge(_('Truncated'), 'warning'),
				E('span', {}, _('Preview output exceeded display limits. Select a specific section to inspect more lines.'))
			]));
		}
		if (res.yaml_text) {
			this.previewYamlBox.appendChild(preBlock(res.yaml_text, 460));
		} else if (res.active_config_exists) {
			this.previewYamlBox.appendChild(E('span', { 'class': 'chord-muted' }, _('No compiled YAML output.')));
		}
	},

	renderDropinList: function(box, files, emptyText) {
		clearNode(box);
		if (!Array.isArray(files) || !files.length) {
			box.appendChild(E('span', { 'class': 'chord-muted' }, emptyText));
			return;
		}
		files.forEach(function(file) {
			var summary = E('summary', {
				'style': 'cursor: pointer; padding: 4px 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;'
			}, [
				E('code', {}, file.name || '—'),
				chordUI.badge(formatSize(file.size), 'neutral'),
				E('span', { 'class': 'chord-muted' }, formatMtime(file.mtime))
			]);
			if (file.truncated)
				summary.appendChild(chordUI.badge(_('Truncated'), 'warning'));
			box.appendChild(E('details', {
				'style': 'margin-bottom: 6px; border: 1px solid rgba(128,128,128,0.22); border-radius: 6px; padding: 4px 8px;'
			}, [
				summary,
				E('div', { 'style': 'margin-top: 6px;' }, preBlock(file.content || '', 320))
			]));
		});
	},

	renderPreview: function(res) {
		this.renderPreviewStatus(res);
		this.populatePreviewSections(res);
		this.renderPreviewYaml(res);
		this.renderDropinList(this.previewOverridesBox, res.overrides_d,
			_('No addon overlay files found in /etc/chord/overrides.d.'));
		this.renderDropinList(this.previewNftDropBox, res.nft_d,
			_('No firewall drop-in files found in /etc/chord/nft.d.'));
	},

	renderPreviewCheck: function(check) {
		var box = this.previewCheckBox;
		clearNode(box);
		box.style.display = 'block';
		var ok = !!(check && check.ok);
		var header = E('div', {
			'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 6px;'
		}, [
			chordUI.badge(ok ? _('concord -t: Valid') : _('concord -t: Failed'), ok ? 'green' : 'red')
		]);
		if (check && check.code != null)
			header.appendChild(chordUI.badge(_('Exit code: ') + check.code, 'neutral'));
		box.appendChild(header);

		var out = check ? String(check.output || check.error || '') : '';
		if (check && check.error && check.output && out.indexOf(check.error) < 0)
			out = check.error + '\n' + out;
		if (!trim(out) && ok)
			out = _('No errors or warnings reported.');
		if (trim(out))
			box.appendChild(preBlock(out, 180));
	},

	loadPreview: function(options) {
		var self = this;
		var opts = options || {};
		var runCheck = !!opts.run_check;
		var section = this._previewSection || '';
		var redact = !!this._previewRedact;
		var reqId = ++this._previewRequestId;

		this._previewLoading = true;
		this.setPreviewBusy(true);
		if (!this._previewLoaded && this.previewStatusBox) {
			clearNode(this.previewStatusBox);
			this.previewStatusBox.appendChild(E('span', { 'class': 'chord-muted' }, _('Loading preview...')));
		}

		return callRuntimePreview(section, redact, false, runCheck).then(function(raw) {
			if (reqId !== self._previewRequestId)
				return;
			var res = unwrapResult(raw);
			if (!res || res.ok === false)
				throw new Error((res && res.error) || _('Failed to load runtime preview'));
			self._preview = res;
			self._previewLoaded = true;
			self.renderPreview(res);
			if (runCheck && res.check)
				self.renderPreviewCheck(res.check);
		}).catch(function(e) {
			if (reqId !== self._previewRequestId)
				return;
			if (!self._previewLoaded && self.previewStatusBox) {
				clearNode(self.previewStatusBox);
				self.previewStatusBox.appendChild(chordUI.badge(_('Preview unavailable'), 'red'));
				self.previewStatusBox.appendChild(E('span', { 'class': 'chord-muted' }, errText(e)));
			}
			notify('error', _('Preview load failed: ') + errText(e));
		}).then(function() {
			if (reqId !== self._previewRequestId)
				return;
			self._previewLoading = false;
			self.setPreviewBusy(false);
		});
	},

	copyPreviewYaml: function() {
		var text = this._preview && this._preview.yaml_text ? String(this._preview.yaml_text) : '';
		if (!text) {
			notify('warning', _('Nothing to copy. Load the preview first.'));
			return;
		}
		function done() {
			notify('success', _('Compiled YAML copied to clipboard.'));
		}
		function fallback() {
			var ta = E('textarea', {
				'style': 'position: fixed; top: -1000px; left: -1000px; opacity: 0;'
			}, text);
			document.body.appendChild(ta);
			ta.select();
			var ok = false;
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(ta);
			if (ok)
				done();
			else
				notify('error', _('Failed to copy YAML to clipboard.'));
		}
		if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
			navigator.clipboard.writeText(text).then(done).catch(fallback);
		} else {
			fallback();
		}
	},

	renderActiveNft: function(res) {
		clearNode(this.previewNftBox);
		if (res.nft_active) {
			this.previewNftBox.appendChild(E('div', { 'style': 'margin-bottom: 6px;' },
				chordUI.badge(_('inet chord table loaded'), 'green')));
			this.previewNftBox.appendChild(preBlock(res.nft_text || '', 360));
		} else {
			this.previewNftBox.appendChild(E('div', { 'style': 'margin-bottom: 6px;' },
				chordUI.badge(_('No active inet chord table'), 'red')));
			if (res.nft_error)
				this.previewNftBox.appendChild(preBlock(res.nft_error, 160));
		}
	},

	loadActiveNft: function() {
		var self = this;
		if (this._nftLoading)
			return;
		this._nftLoading = true;
		this.previewNftBtn.disabled = true;
		clearNode(this.previewNftBox);
		this.previewNftBox.appendChild(E('span', { 'class': 'chord-muted' }, _('Loading active nftables...')));

		callRuntimePreview(this._previewSection || '', !!this._previewRedact, true, false).then(function(raw) {
			var res = unwrapResult(raw);
			if (!res || res.ok === false)
				throw new Error((res && res.error) || _('Failed to load active nftables'));
			self._nftLoaded = true;
			self.renderActiveNft(res);
		}).catch(function(e) {
			clearNode(self.previewNftBox);
			self.previewNftBox.appendChild(E('div', { 'style': 'margin-bottom: 6px;' },
				chordUI.badge(_('Failed to load active nftables'), 'red')));
			self.previewNftBox.appendChild(preBlock(errText(e), 160));
		}).then(function() {
			self._nftLoading = false;
			self.previewNftBtn.disabled = false;
		});
	},

	buildContent: function() {
		var self = this;
		chordUI.ensureStyles();

		var profilesPane = E('div', {}, [
			this.buildLocalProfilesSection(),
			this.buildSubscriptionsSection()
		]);

		var tabsEl = chordUI.tabs([
			{ key: 'profiles', label: _('Profiles & Subscriptions'), content: profilesPane },
			{ key: 'preview', label: _('Compiled & Injected Preview'), content: this.buildPreviewTab() }
		], this.activeTab || 'profiles', function(key) {
			self.activeTab = key;
			if (key === 'preview' && !self._previewLoaded && !self._previewLoading)
				self.loadPreview();
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Profiles and Subscriptions')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Manage local YAML profiles and scheduled remote subscriptions from a single page.')),
			E('div', { 'class': 'cbi-section' }, [tabsEl])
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
