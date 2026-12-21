'use strict';

'require view';
'require ui';
'require rpc';
'require uci';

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
		errors.push(_('YAML 内容不能为空。'));
		return errors;
	}
	if (/\t/.test(content))
		errors.push(_('YAML 缩进不能包含 Tab，请使用空格。'));
	if (!/^[A-Za-z0-9_.-]+\s*:/m.test(content))
		errors.push(_('未检测到顶层 YAML 键，请检查 YAML 内容格式。'));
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
			throw new Error(res.error || _('YAML 校验失败'));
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
		reader.onerror = function() { reject(new Error(_('读取文件失败。'))); };
		reader.readAsText(file);
	});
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
				throw new Error(res.error || _('读取 Profile 失败'));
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
				'style': 'width: 100%; font-family: monospace;',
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
			'style': 'width: 100%; min-height: 420px; font-family: monospace; white-space: pre;'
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
					setResult('error', _('Profile 文件名需以 .yaml 结尾，且仅包含字母、数字、点、下划线和连字符。'));
					return;
				}
				if (isNew || textarea.value !== initialContent) {
					setResult('info', _('本地基础校验通过。保存后将由后端执行完整 YAML 解析校验。'));
					return;
				}
				validateBtn.disabled = true;
				setResult('info', _('正在校验 YAML…'));
				validateWithServer(name).then(function(info) {
					setResult('success', _('YAML 校验通过：策略组数量 ') + info.groups.length +
						(info.match_target ? _('，MATCH 目标组：') + info.match_target : ''));
				}).catch(function(e) {
					setResult('error', _('YAML 校验失败：') + errText(e));
				}).then(function() {
					validateBtn.disabled = false;
				});
			}
		}, _('校验 YAML'));

		var saveBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				var name = currentName();
				var errors = validateYamlLocal(textarea.value);
				if (!isValidProfileName(name)) {
					setResult('error', _('Profile 文件名需以 .yaml 结尾，且仅包含字母、数字、点、下划线和连字符。'));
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
						throw new Error(res.error || _('保存失败'));
					ui.hideModal();
					ui.addNotification(null, E('p', {}, _('Profile 已保存：') + name), 'success');
					return validateWithServer(name).then(function(info) {
						ui.addNotification(null, E('p', {}, _('YAML 校验通过：') + name + _('，策略组数量：') + info.groups.length), 'success');
					}).catch(function(e) {
						ui.addNotification(null, E('p', {}, _('Profile 已保存，但 YAML 校验未通过：') + errText(e)), 'warning');
					}).then(function() {
						return self.refreshProfiles();
					});
				}).catch(function(e) {
					setResult('error', _('保存失败：') + errText(e));
					saveBtn.disabled = false;
					validateBtn.disabled = false;
				});
			}
		}, _('保存'));

		ui.showModal(isNew ? _('新建 Profile') : _('编辑 Profile'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Profile 文件名')),
				E('div', { 'class': 'cbi-value-field' }, [
					nameNode,
					E('div', { 'class': 'cbi-value-description' },
						_('保存到 /etc/chord/profiles/，仅允许字母、数字、点、下划线和连字符，且以 .yaml 结尾。'))
				])
			]),
			E('div', { 'style': 'margin-top: 8px;' }, textarea),
			resultBox,
			E('div', { 'class': 'right', 'style': 'margin-top: 1em; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;' }, [
				E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); } }, _('取消')),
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
					throw new Error(res.error || _('服务重载失败'));
				ui.addNotification(null, E('p', {}, _('已切换当前 Profile：') + name), 'success');
			}).catch(function(e) {
				ui.addNotification(null, E('p', {}, _('Profile 已切换，但服务重载失败：') + errText(e)), 'warning');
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
		var message = _('确定要删除 Profile：') + name + _('？此操作不可恢复。') +
			(active ? _(' 这是当前正在使用的 Profile，删除后请切换到其它 Profile 并重新应用。') : '');

		confirmModal(_('删除 Profile'), message, _('删除'), 'cbi-button-remove', function() {
			return callDeleteProfile(name).then(function(raw) {
				var res = unwrapResult(raw);
				if (res && res.ok === false)
					throw new Error(res.error || _('删除失败'));
				ui.addNotification(null, E('p', {}, _('已删除 Profile：') + name), 'success');
				return self.refreshProfiles();
			});
		});
	},

	validateNamedProfile: function(name, btn) {
		if (btn)
			btn.disabled = true;
		return validateWithServer(name).then(function(info) {
			ui.addNotification(null, E('p', {}, _('YAML 校验通过：') + name +
				_('，策略组数量：') + info.groups.length +
				(info.match_target ? _('，MATCH 目标组：') + info.match_target : '')), 'success');
		}).catch(function(e) {
			ui.addNotification(null, E('p', {}, _('YAML 校验失败：') + name + ' — ' + errText(e)), 'error');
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
					E('span', {}, _('无法读取 Profile 列表：') + this.profilesError),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'style': 'padding: 2px 8px;',
						'click': function() { self.refreshProfiles(); }
					}, _('重试'))
				]));
			}
		}

		if (!this.profiles.length) {
			body.appendChild(E('tr', {}, [
				E('td', { 'colspan': '4', 'style': 'text-align: center; opacity: 0.7; padding: 16px;' },
					_('暂无 Profile，请上传或新建 YAML 配置。'))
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
			}, active ? _('当前使用中') : _('设为当前'));

			var editBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'style': 'padding: 2px 8px;',
				'click': function() { self.openEditor(profile.name); }
			}, _('编辑'));

			var validateBtn = E('button', {
				'class': 'btn cbi-button',
				'style': 'padding: 2px 8px;',
				'click': function() { self.validateNamedProfile(profile.name, validateBtn); }
			}, _('校验 YAML'));

			var deleteBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() { self.requestDeleteProfile(profile.name); }
			}, _('删除'));

			body.appendChild(E('tr', {}, [
				E('td', { 'style': 'word-break: break-all;' }, [
					E('code', {}, profile.name),
					' ',
					active ? E('span', {
						'style': 'margin-left: 6px; padding: 1px 8px; border-radius: 10px; background: rgba(46,125,50,0.15); color: #2e7d32; font-size: 85%;'
					}, _('当前生效')) : ''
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
			'style': 'width: 16em; font-family: monospace;',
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
					ui.addNotification(null, E('p', {}, _('请选择要上传的 YAML 文件。')), 'warning');
					return;
				}
				if (!isValidProfileName(name)) {
					ui.addNotification(null, E('p', {}, _('Profile 文件名需以 .yaml 结尾，且仅包含字母、数字、点、下划线和连字符。')), 'error');
					return;
				}

				var original = uploadBtn.textContent;
				uploadBtn.disabled = true;
				uploadBtn.textContent = _('正在上传…');

				readFileText(file).then(function(content) {
					var errors = validateYamlLocal(content);
					if (errors.length)
						throw new Error(errors.join(' '));
					return callSaveProfile(name, content).then(function(raw) {
						var res = unwrapResult(raw);
						if (res && res.ok === false)
							throw new Error(res.error || _('上传失败'));
					});
				}).then(function() {
					self.upload.file = null;
					self.upload.name = '';
					self.upload.fileName = '';
					nameInput.value = '';
					fileInput.value = '';
					return self.refreshProfiles().then(function() {
						return validateWithServer(name).then(function(info) {
							ui.addNotification(null, E('p', {}, _('Profile 已上传并保存：') + name + _('，策略组数量：') + info.groups.length), 'success');
						}).catch(function(e) {
							ui.addNotification(null, E('p', {}, _('Profile 已上传，但 YAML 校验未通过：') + errText(e)), 'warning');
						});
					});
				}).catch(function(e) {
					ui.addNotification(null, E('p', {}, _('上传失败：') + errText(e)), 'error');
				}).then(function() {
					uploadBtn.disabled = false;
					uploadBtn.textContent = original;
				});
			}
		}, _('上传并保存'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('上传 Profile')),
			E('div', { 'class': 'cbi-map-descr' },
				_('在线上传 YAML 配置到 /etc/chord/profiles/。上传内容会先做本地基础检查，保存后由后端执行完整 YAML 解析校验；原始 Profile 不会被编译流程修改。')),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('选择 YAML 文件')),
				E('div', { 'class': 'cbi-value-field' }, fileInput)
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('目标文件名')),
				E('div', { 'class': 'cbi-value-field' }, [
					nameInput,
					E('div', { 'class': 'cbi-value-description' },
						_('仅允许字母、数字、点、下划线和连字符，且必须以 .yaml 结尾。'))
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
			return Promise.reject(new Error(_('订阅 URL 必须以 http:// 或 https:// 开头且不能包含空白字符。')));

		if (!sub.profile && sub.section)
			sub.profile = sub.section + '.yaml';

		if (!sub.profile || !isValidProfileName(sub.profile))
			return Promise.reject(new Error(_('目标 Profile 文件名需以 .yaml 结尾，且仅包含字母、数字、点、下划线和连字符。')));

		if (!/^\d+$/.test(sub.interval_hours) || parseInt(sub.interval_hours, 10) < 1 || parseInt(sub.interval_hours, 10) > 8760)
			return Promise.reject(new Error(_('定时更新间隔必须为 1–8760 之间的整数小时。')));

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
			btn.textContent = _('正在拉取…');
		}

		this.saveSettings().then(function() {
			return callUpdateSubscription(sub.section);
		}).then(function(raw) {
			var res = unwrapResult(raw);
			if (res && res.ok === false)
				throw new Error(res.error || _('订阅更新失败'));
			var msg = _('订阅更新完成：') + (sub.profile || sub.section);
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
					_('暂无订阅，请在下方添加订阅 URL。'))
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
				'style': 'width: 100%; min-width: 220px; font-family: monospace;',
				'value': sub.url || ''
			});
			urlInput.addEventListener('input', function() { sub.url = urlInput.value; });
			urlInput.addEventListener('change', function() { sub.url = urlInput.value; });

			var profileInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width: 100%; min-width: 140px; font-family: monospace;',
				'placeholder': 'example.yaml',
				'value': sub.profile || ''
			});
			profileInput.addEventListener('input', function() { sub.profile = profileInput.value; });
			profileInput.addEventListener('change', function() { sub.profile = profileInput.value; });

			var intervalInput = E('input', {
				'type': 'number',
				'class': 'cbi-input-text',
				'style': 'width: 6.5em;',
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
			}, _('立即拉取'));

			var removeBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'style': 'padding: 2px 8px;',
				'click': function() {
					var idx = self.subs.indexOf(sub);
					if (idx >= 0)
						self.subs.splice(idx, 1);
					self.renderSubs();
				}
			}, _('删除'));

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
			'style': 'width: 18em; font-family: monospace;',
			'placeholder': _('订阅 URL（http:// 或 https://）'),
			'value': this.newSub.url || ''
		});
		newUrlInput.addEventListener('input', function() { self.newSub.url = newUrlInput.value; });

		var newProfileInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width: 12em; font-family: monospace;',
			'placeholder': 'example.yaml',
			'value': this.newSub.profile || ''
		});
		newProfileInput.addEventListener('input', function() { self.newSub.profile = newProfileInput.value; });

		var newIntervalInput = E('input', {
			'type': 'number',
			'class': 'cbi-input-text',
			'style': 'width: 6.5em;',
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
					ui.addNotification(null, E('p', {}, _('订阅已添加，点击“保存并应用”后生效。')), 'info');
				}).catch(function(e) {
					ui.addNotification(null, E('p', {}, _('添加订阅失败：') + errText(e)), 'error');
				});
			}
		}, _('添加订阅'));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('订阅 URL 定时更新与手动拉取')),
			E('div', { 'class': 'cbi-map-descr' },
				_('订阅由后端下载到暂存文件，经 concord 校验通过后原子替换目标 Profile；失败时保留原有 Profile。保存后可按间隔定时更新，也可对任意订阅点击“立即拉取”。')),
			E('div', { 'style': 'overflow-x: auto;' }, E('table', {
				'class': 'table',
				'style': 'width: 100%; border-collapse: collapse;'
			}, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'style': 'text-align: left;' }, _('启用')),
					E('th', { 'style': 'text-align: left;' }, _('订阅 URL')),
					E('th', { 'style': 'text-align: left;' }, _('目标 Profile')),
					E('th', { 'style': 'text-align: left;' }, _('间隔（小时）')),
					E('th', { 'style': 'text-align: left;' }, _('最近更新')),
					E('th', { 'style': 'text-align: left;' }, _('操作'))
				])),
				this.subBody
			])),
			E('div', {
				'style': 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px;'
			}, [newUrlInput, newProfileInput, newIntervalInput, addBtn]),
			E('div', { 'class': 'cbi-value-description', 'style': 'margin-top: 6px;' },
				_('新增订阅后需保存才会写入 UCI；立即拉取会自动先保存当前订阅设置。'))
		]);
	},

	buildContent: function() {
		var self = this;

		this.profilesErrorBox = E('div', {});
		this.profilesBody = E('tbody', {});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord Profile 与订阅管理')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Profile 保存在 /etc/chord/profiles/*.yaml，编译过程只读解析，绝不原地改写。切换 Profile 或保存订阅后会校验配置并热重载。')),
			E('div', {
				'style': 'margin: 8px 0; padding: 8px 12px; border-left: 4px solid #3b82f6;'
			}, [
				E('strong', {}, _('当前生效 Profile：')),
				' ',
				E('code', {}, this.activeSetting || _('（自动选择）')),
				' ',
				E('span', { 'style': 'opacity: 0.75;' }, _('共 ') + this.profiles.length + _(' 个 Profile'))
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
					E('h3', { 'style': 'margin: 0;' }, _('Profile 列表')),
					E('div', { 'style': 'margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px;' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-add',
							'click': function() { self.openEditor(null); }
						}, _('新建 Profile')),
						E('button', {
							'class': 'btn cbi-button',
							'click': function() {
								var btn = this;
								btn.disabled = true;
								self.refreshProfiles().then(function() { btn.disabled = false; });
							}
						}, _('刷新列表'))
					])
				]),
				this.profilesErrorBox,
				E('div', { 'style': 'overflow-x: auto;' }, E('table', {
					'class': 'table',
					'style': 'width: 100%; border-collapse: collapse;'
				}, [
					E('thead', {}, E('tr', {}, [
						E('th', { 'style': 'text-align: left;' }, _('名称')),
						E('th', { 'style': 'text-align: left;' }, _('大小')),
						E('th', { 'style': 'text-align: left;' }, _('修改时间')),
						E('th', { 'style': 'text-align: left;' }, _('操作'))
					])),
					this.profilesBody
				]))
			]),
			this.buildUploadSection(),
			this.buildSubsSection(),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 8px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						'click': function(ev) { self.handleSaveApply(ev, '0'); }
					}, _('保存并应用')),
					E('button', {
						'class': 'btn cbi-button cbi-button-save',
						'click': function(ev) { self.handleSave(ev); }
					}, _('保存订阅设置')),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) { self.handleReset(ev); }
					}, _('放弃修改'))
				])
			])
		]);
	},

	render: function(data) {
		this.initState(data);
		this.root = E('div', { 'class': 'chord-profiles-view' });
		this.root.appendChild(this.buildContent());
		this.renderProfiles();
		this.renderSubs();
		return this.root;
	},

	handleSave: function() {
		var self = this;
		return this.saveSettings().then(function() {
			ui.addNotification(null, E('p', {}, _('订阅设置已保存。')), 'info');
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
