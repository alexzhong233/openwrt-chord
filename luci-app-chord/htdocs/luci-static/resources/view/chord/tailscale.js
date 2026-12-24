'use strict';

'require view';
'require form';
'require uci';
'require ui';
'require poll';
'require rpc';
'require chord.ui as chordUI';

var callTailscaleStatus = rpc.declare({
	object: 'luci.chord',
	method: 'tailscale_status',
	expect: {}
});

var callTailscaleClearState = rpc.declare({
	object: 'luci.chord',
	method: 'tailscale_clear_state',
	expect: {}
});

var callListGroups = rpc.declare({
	object: 'luci.chord',
	method: 'list_groups',
	params: ['profile'],
	expect: {}
});

var STATE_INFO = {
	running: { label: _('Running'), variant: 'running' },
	needs_login: { label: _('Needs Login'), variant: 'warning' },
	needs_approval: { label: _('Needs Approval'), variant: 'warning' },
	starting: { label: _('Starting'), variant: 'blue' },
	missing_lib: { label: _('Missing Library'), variant: 'warning' },
	unsupported_core: { label: _('Unsupported on Mihomo'), variant: 'warning' },
	disabled: { label: _('Disabled'), variant: 'neutral' },
	error: { label: _('Error'), variant: 'error' }
};

function trim(s) {
	return String(s == null ? '' : s).trim();
}

function toBool(v, def) {
	if (v == null || v === '')
		return !!def;
	if (typeof v === 'boolean')
		return v;
	if (Array.isArray(v))
		v = v.length ? v[0] : '';
	var s = String(v).trim().toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on' || s === 'enabled';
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

function errorText(res, fallback) {
	if (!res)
		return fallback;
	if (typeof res === 'string')
		return res;
	if (res.error)
		return String(res.error);
	if (res.output)
		return String(res.output);
	if (res.message)
		return String(res.message);
	return fallback;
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

function clearNode(node) {
	if (!node)
		return;
	while (node.firstChild)
		node.removeChild(node.firstChild);
}

function pickBool(obj, keys) {
	if (!obj || typeof obj !== 'object')
		return undefined;
	for (var i = 0; i < keys.length; i++) {
		var k = keys[i];
		if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null && obj[k] !== '')
			return toBool(obj[k], false);
	}
	return undefined;
}

function mapStateString(value) {
	var s = trim(value).toLowerCase().replace(/[\s-]+/g, '_');
	if (!s)
		return '';
	if (['running', 'up', 'connected', 'online', 'active', 'started', 'ready', 'logged_in', 'authenticated', 'authorized'].indexOf(s) >= 0)
		return 'running';
	if (s.indexOf('approval') >= 0 || s.indexOf('approve') >= 0)
		return 'needs_approval';
	if (s.indexOf('login') >= 0 || s.indexOf('auth') >= 0 || s === 'logged_out' || s === 'unauthenticated')
		return 'needs_login';
	if (['starting', 'initializing', 'initialising', 'connecting', 'bootstrapping', 'pending', 'loading'].indexOf(s) >= 0)
		return 'starting';
	if (['disabled', 'stopped', 'off', 'inactive'].indexOf(s) >= 0)
		return 'disabled';
	if (s === 'missing_lib')
		return 'missing_lib';
	if (['error', 'failed', 'failure', 'fatal', 'unavailable'].indexOf(s) >= 0)
		return 'error';
	return '';
}

function normalizeLogs(raw) {
	raw = raw || {};
	var value = null;
	var keys = ['logs', 'log', 'recent_logs', 'tailscale_logs', 'runtime_logs'];
	for (var i = 0; i < keys.length; i++) {
		if (raw[keys[i]] != null) {
			value = raw[keys[i]];
			break;
		}
	}
	if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.lines))
		value = value.lines;

	var items = [];
	if (typeof value === 'string')
		items = value.split(/\r?\n/);
	else if (Array.isArray(value))
		items = value;
	else if (value && typeof value === 'object')
		items = Object.keys(value).map(function(k) { return value[k]; });

	var out = [];
	items.forEach(function(item) {
		var line = '';
		if (typeof item === 'string' || typeof item === 'number')
			line = String(item);
		else if (item && typeof item === 'object')
			line = String(item.line != null ? item.line :
				(item.message != null ? item.message :
				(item.msg != null ? item.msg :
				(item.text != null ? item.text : ''))));
		line = line.replace(/[\r\n]+$/, '');
		if (trim(line))
			out.push(line);
	});
	return out;
}

function normalizeStatus(raw) {
	var data = unwrapResult(raw);
	if (!data || typeof data !== 'object' || Array.isArray(data))
		data = {};

	var enabled = (Object.prototype.hasOwnProperty.call(data, 'enabled') && data.enabled != null && data.enabled !== '')
		? toBool(data.enabled, false)
		: toBool(uci.get('chord', 'tailscale', 'enabled'), false);

	var loginUrl = trim(data.login_url != null ? data.login_url :
		(data.loginUrl != null ? data.loginUrl :
		(data.loginURL != null ? data.loginURL :
		(data.auth_url != null ? data.auth_url :
		(data.tailscale_login_url != null ? data.tailscale_login_url : '')))));

	var libraryInstalled = pickBool(data, [
		'library_installed', 'lib_installed', 'libconcord_installed',
		'tsnet_installed', 'library_present', 'lib_present',
		'library_exists', 'lib_exists', 'installed'
	]);
	if (libraryInstalled === undefined && data.library && typeof data.library === 'object')
		libraryInstalled = pickBool(data.library, ['installed', 'present', 'exists', 'available']);
	if (libraryInstalled === undefined && typeof data.library === 'string')
		libraryInstalled = trim(data.library) !== '';

	var state = '';
	var stateKeys = ['state', 'tailnet_state', 'connection_state', 'tsnet_state', 'tailscale_state', 'status_state'];
	for (var i = 0; i < stateKeys.length; i++) {
		if (typeof data[stateKeys[i]] === 'string' && trim(data[stateKeys[i]])) {
			state = mapStateString(data[stateKeys[i]]);
			if (state)
				break;
		}
	}
	if (!state) {
		if (pickBool(data, ['needs_approval', 'approval_required', 'needs_approve', 'pending_approval', 'awaiting_approval']) === true)
			state = 'needs_approval';
		else if (pickBool(data, ['needs_login', 'login_required', 'auth_required', 'logged_out', 'unauthenticated']) === true)
			state = 'needs_login';
		else if (pickBool(data, ['starting', 'initializing', 'initialising', 'connecting', 'bootstrapping']) === true)
			state = 'starting';
		else if (data.ok === false || pickBool(data, ['failed', 'has_error', 'error']) === true ||
			(typeof data.error === 'string' && trim(data.error)) ||
			(typeof data.last_error === 'string' && trim(data.last_error)))
			state = 'error';
		else if (!enabled)
			state = 'disabled';
		else if (pickBool(data, ['running', 'connected', 'up', 'online', 'tailnet_running', 'tsnet_running', 'daemon_running']) === true)
			state = 'running';
		else if (loginUrl)
			state = 'needs_login';
		else if (pickBool(data, ['logged_in', 'authenticated', 'authorized']) === false)
			state = 'needs_login';
		else if (libraryInstalled === false)
			state = 'error';
		else
			state = 'starting';
	}
	if (libraryInstalled === undefined)
		libraryInstalled = (state !== 'error' && state !== 'disabled');

	var outboundActive = pickBool(data, [
		'outbound_active', 'tailscale_outbound_active', 'tailscale_outbound_enabled',
		'outbound_enabled', 'outbound_ready', 'tailscale_outbound'
	]);
	if (outboundActive === undefined) {
		var outb = data.outbound;
		if (typeof outb === 'boolean') {
			outboundActive = outb;
		} else if (typeof outb === 'string') {
			var ol = trim(outb).toLowerCase();
			outboundActive = ol === 'tailscale' || ol === 'active' || ol === 'true' ||
				ol === '1' || ol.indexOf('tailscale') >= 0;
		} else if (outb && typeof outb === 'object') {
			if (Array.isArray(outb)) {
				outboundActive = outb.some(function(item) {
					if (typeof item === 'string')
						return trim(item).toUpperCase() === 'TAILSCALE';
					if (item && typeof item === 'object')
						return trim(item.name || item.tag || item.group || '').toUpperCase() === 'TAILSCALE' &&
							(item.active === undefined || toBool(item.active, true));
					return false;
				});
			} else {
				outboundActive = toBool(outb.active != null ? outb.active : outb.enabled, false) ||
					trim(outb.name || outb.tag || '').toUpperCase() === 'TAILSCALE';
			}
		}
	}
	if (outboundActive === undefined && Array.isArray(data.outbounds)) {
		outboundActive = data.outbounds.some(function(item) {
			if (typeof item === 'string')
				return trim(item).toUpperCase() === 'TAILSCALE';
			if (item && typeof item === 'object')
				return trim(item.name || item.tag || item.group || '').toUpperCase() === 'TAILSCALE' &&
					(item.active === undefined || toBool(item.active, true));
			return false;
		});
	}
	if (outboundActive === undefined)
		outboundActive = false;

	var ephemeral = pickBool(data, ['ephemeral', 'is_ephemeral']);
	if (ephemeral === undefined)
		ephemeral = toBool(uci.get('chord', 'tailscale', 'ephemeral'), false);

	var stateSaved = pickBool(data, [
		'state_persisted', 'state_saved', 'persisted', 'saved',
		'has_state', 'state_exists', 'state_present', 'auth_state_saved'
	]);
	if (stateSaved === undefined && typeof data.persistence === 'boolean')
		stateSaved = data.persistence;

	var loggedIn = pickBool(data, ['logged_in', 'authenticated', 'authorized', 'has_auth', 'has_node_state']);
	if (loggedIn === undefined) {
		if (state === 'needs_login')
			loggedIn = false;
		else if (state === 'running')
			loggedIn = true;
	}

	var persistenceText = '';
	if (typeof data.persistence === 'string')
		persistenceText = trim(data.persistence);
	else if (typeof data.state_persistence === 'string')
		persistenceText = trim(data.state_persistence);
	else if (typeof data.storage === 'string')
		persistenceText = trim(data.storage);
	else if (typeof data.state_storage === 'string')
		persistenceText = trim(data.state_storage);

	var persistenceMode = '';
	if (persistenceText) {
		var pl = persistenceText.toLowerCase();
		if (pl.indexOf('ephemeral') >= 0 || pl.indexOf('memory') >= 0 || pl.indexOf('tmpfs') >= 0)
			persistenceMode = 'ephemeral';
		else if (pl.indexOf('not') >= 0 || pl.indexOf('none') >= 0 || pl.indexOf('login') >= 0 || pl.indexOf('logged_out') >= 0)
			persistenceMode = 'not_logged_in';
		else if (pl.indexOf('persist') >= 0 || pl.indexOf('saved') >= 0 || pl.indexOf('disk') >= 0 || pl.indexOf('storage') >= 0)
			persistenceMode = 'saved';
	}
	if (!persistenceMode) {
		if (ephemeral)
			persistenceMode = 'ephemeral';
		else if (stateSaved === true)
			persistenceMode = 'saved';
		else if (state === 'disabled' || state === 'missing_lib' || state === 'needs_login' || loggedIn === false)
			persistenceMode = 'not_logged_in';
		else if (stateSaved === false)
			persistenceMode = 'not_logged_in';
		else if (loggedIn === true || state === 'running' || state === 'starting' || state === 'needs_approval')
			persistenceMode = 'saved';
		else
			persistenceMode = 'not_logged_in';
	}

	var errorMsg = '';
	if (typeof data.error === 'string')
		errorMsg = trim(data.error);
	else if (data.error && typeof data.error === 'object' && data.error.message != null)
		errorMsg = trim(data.error.message);
	else if (typeof data.last_error === 'string')
		errorMsg = trim(data.last_error);

	return {
		ok: data.ok !== false,
		enabled: enabled,
		libraryInstalled: !!libraryInstalled,
		state: state,
		loginUrl: loginUrl,
		logs: normalizeLogs(data),
		outboundActive: !!outboundActive,
		persistence: persistenceMode,
		error: errorMsg
	};
}

function normalizeGroups(raw) {
	var res = unwrapResult(raw);
	var list = [];
	if (Array.isArray(res))
		list = res;
	else if (res && typeof res === 'object' && Array.isArray(res.groups))
		list = res.groups;
	else if (res && typeof res === 'object' && Array.isArray(res.items))
		list = res.items;

	var out = [];
	list.forEach(function(item) {
		var name = '';
		if (typeof item === 'string' || typeof item === 'number')
			name = trim(item);
		else if (item && typeof item === 'object')
			name = trim(item.name != null ? item.name :
				(item.group != null ? item.group :
				(item.value != null ? item.value :
				(item.label != null ? item.label : ''))));
		if (!name || name.toUpperCase() === 'TAILSCALE')
			return;
		if (out.indexOf(name) < 0)
			out.push(name);
	});
	return out;
}

function summaryRow(label, values) {
	var nodes = Array.isArray(values) ? values : [values];
	return E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;' }, [
		E('span', { 'class': 'chord-muted', 'style': 'min-width:170px;' }, label),
		E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;' }, nodes)
	]);
}

function validControlUrl(value) {
	var v = trim(value);
	if (v === '')
		return true;
	if (/\s/.test(v))
		return _('Control URL must not contain whitespace.');
	if (!/^https?:\/\//i.test(v))
		return _('Control URL must be empty or start with http:// or https://.');
	return true;
}

function validInboundTcp(value) {
	var s = trim(value);
	if (s === '')
		return true;
	if (!/^\d+$/.test(s))
		return _('TCP port must be an integer between 2 and 65535.');
	var n = parseInt(s, 10);
	if (n < 2 || n > 65535)
		return _('TCP port must be between 2 and 65535 (port 1 is reserved for Tailscale PeerAPI).');
	return true;
}

function validInboundUdp(value) {
	var s = trim(value);
	if (s === '')
		return true;
	if (!/^\d+$/.test(s))
		return _('UDP port must be an integer between 1 and 65535.');
	var n = parseInt(s, 10);
	if (n < 1 || n > 65535)
		return _('UDP port must be between 1 and 65535.');
	return true;
}

return view.extend({
	statusData: null,
	statusHost: null,
	logsSection: null,
	logBody: null,
	_statusSig: null,
	_logsSig: null,

	load: function() {
		return Promise.all([
			uci.load('chord').catch(function() { return null; }),
			callTailscaleStatus().catch(function(err) {
				return { ok: false, error: errText(err) };
			}),
			callListGroups('').catch(function() { return {}; })
		]).then(function(res) {
			if (!uci.get('chord', 'tailscale'))
				uci.add('chord', 'tailscale', 'tailscale');
			return {
				status: res[1] || {},
				groups: normalizeGroups(res[2])
			};
		});
	},

	updateStatus: function(raw) {
		this.statusData = raw || {};
		var st = normalizeStatus(this.statusData);

		var statusSig = JSON.stringify({
			ok: st.ok,
			enabled: st.enabled,
			libraryInstalled: st.libraryInstalled,
			state: st.state,
			loginUrl: st.loginUrl,
			outboundActive: st.outboundActive,
			persistence: st.persistence,
			error: st.error
		});
		if (statusSig !== this._statusSig) {
			this._statusSig = statusSig;
			this.renderStatusCard(st);
		}

		var logsSig = JSON.stringify(st.logs);
		if (logsSig !== this._logsSig) {
			this._logsSig = logsSig;
			this.renderLogs(st.logs);
		}
	},

	renderStatusCard: function(st) {
		if (!this.statusHost)
			return;

		var self = this;
		clearNode(this.statusHost);

		var stateInfo = STATE_INFO[st.state] || STATE_INFO.disabled;
		var stateNodes = [chordUI.badge(stateInfo.label, stateInfo.variant)];
		if (st.error)
			stateNodes.push(E('span', { 'class': 'chord-muted' }, st.error));

		var libraryNodes = [];
		if (st.libraryInstalled) {
			libraryNodes.push(chordUI.badge(_('Installed'), 'ok'));
			libraryNodes.push(E('code', {}, '/usr/bin/libconcord_tsnet.so'));
		} else {
			libraryNodes.push(chordUI.badge(_('Not Installed'), 'warning'));
			libraryNodes.push(E('span', { 'class': 'chord-muted' }, _('chord-tsnet is not installed. Install it with:')));
			libraryNodes.push(E('code', {}, 'apk add chord-tsnet'));
			libraryNodes.push(E('span', { 'class': 'chord-muted' }, _('or')));
			libraryNodes.push(E('code', {}, 'opkg install chord-tsnet'));
		}

		var outboundBadge = chordUI.badge(
			st.outboundActive ? _('Active') : _('Inactive'),
			st.outboundActive ? 'running' : 'neutral'
		);

		var persistenceBadge;
		if (st.persistence === 'saved')
			persistenceBadge = chordUI.badge(_('State saved in /etc/chord/tsnet'), 'ok');
		else if (st.persistence === 'ephemeral')
			persistenceBadge = chordUI.badge(_('Ephemeral in-memory'), 'blue');
		else
			persistenceBadge = chordUI.badge(_('Not logged in'), 'warning');

		this.statusHost.appendChild(E('h3', {}, _('Tailscale Status')));
		this.statusHost.appendChild(E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
			summaryRow(_('Tsnet Library'), libraryNodes),
			summaryRow(_('Tailnet State'), stateNodes),
			summaryRow(_('TAILSCALE Outbound'), [outboundBadge]),
			summaryRow(_('State Persistence'), [persistenceBadge])
		]));

		if (st.loginUrl) {
			var urlInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'readonly': 'readonly',
				'value': st.loginUrl,
				'title': _('Select and copy the login URL'),
				'style': 'flex:1 1 320px;min-width:0;font-family:monospace;',
				'click': function(ev) { ev.currentTarget.select(); },
				'focus': function(ev) { ev.currentTarget.select(); }
			});

			var openBtn = E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'type': 'button',
				'click': function() {
					if (!/^https?:\/\//i.test(st.loginUrl)) {
						notify('warning', _('Login URL is not a valid HTTP(S) URL.'));
						return;
					}
					window.open(st.loginUrl, '_blank', 'noopener');
				}
			}, _('Open Login Page'));

			var copyBtn = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() {
					if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
						navigator.clipboard.writeText(st.loginUrl).then(function() {
							notify('info', _('Login URL copied to clipboard.'));
						}, function() {
							urlInput.focus();
							urlInput.select();
						});
					} else {
						urlInput.focus();
						urlInput.select();
						try {
							document.execCommand('copy');
							notify('info', _('Login URL copied to clipboard.'));
						} catch (e) {}
					}
				}
			}, _('Copy URL'));

			this.statusHost.appendChild(E('div', {
				'style': 'margin:10px 0;padding:8px 12px;border-left:4px solid #e6a23c;'
			}, [
				E('div', { 'style': 'font-weight:600;margin-bottom:4px;' }, _('Interactive Login Required')),
				E('div', { 'class': 'cbi-value-description', 'style': 'margin-bottom:6px;' },
					_('Open the login URL in a new tab, or copy it into a browser to authenticate this node.')),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [
					urlInput,
					openBtn,
					copyBtn
				])
			]));
		}

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() { return self.handleRefresh(); }
		}, _('Refresh Status'));

		var resetBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'type': 'button',
			'click': function() { self.confirmResetNodeState(); }
		}, _('Reset Node State'));

		this.statusHost.appendChild(E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;'
		}, [refreshBtn, resetBtn]));
	},

	buildLogsSection: function() {
		this.logBody = E('div', {});
		var details = E('details', { 'style': 'margin-top:4px;' }, [
			E('summary', { 'style': 'cursor:pointer;font-weight:600;' }, _('Recent [Tailscale] Logs')),
			this.logBody
		]);
		details.open = true;
		return E('div', { 'class': 'cbi-section' }, [details]);
	},

	renderLogs: function(logs) {
		if (!this.logBody)
			return;
		clearNode(this.logBody);

		logs = Array.isArray(logs) ? logs : [];
		if (!logs.length) {
			this.logBody.appendChild(E('div', {
				'class': 'chord-muted',
				'style': 'padding:6px 0;'
			}, _('No [Tailscale] runtime logs.')));
			return;
		}

		this.logBody.appendChild(E('pre', {
			'style': 'margin:6px 0 0 0;padding:8px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:90%;border:1px solid rgba(128,128,128,0.3);border-radius:4px;'
		}, logs.join('\n')));
	},

	refreshStatus: function() {
		var self = this;
		return callTailscaleStatus().then(function(st) {
			self.updateStatus(st || {});
			return st;
		}, function() {
			return null;
		});
	},

	handleRefresh: function() {
		var self = this;
		return callTailscaleStatus().then(function(st) {
			self.updateStatus(st || {});
			notify('info', _('Tailscale status refreshed.'));
		}, function(err) {
			notify('error', _('Failed to refresh Tailscale status: ') + errText(err));
		});
	},

	confirmResetNodeState: function() {
		var self = this;
		var okBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'type': 'button',
			'click': function() {
				okBtn.disabled = true;
				ui.hideModal();
				callTailscaleClearState().then(function(raw) {
					var res = unwrapResult(raw);
					if (res === false || (res && typeof res === 'object' && (res.ok === false || res.error)))
						notify('error', _('Reset Tailscale node state failed: ') + errorText(res, _('Unknown error')));
					else
						notify('info', _('Tailscale node state cleared.'));
					return self.refreshStatus();
				}, function(err) {
					notify('error', _('Reset Tailscale node state failed: ') + errText(err));
					return self.refreshStatus();
				});
			}
		}, _('Reset Node State'));

		ui.showModal(_('Reset Tailscale Node State'), [
			E('p', {}, _('This clears the saved Tailscale node state and login session in /etc/chord/tsnet. The node will need to log in again and be re-approved on your tailnet.')),
			E('div', { 'class': 'right', 'style': 'margin-top:1em;' }, [
				E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')),
				okBtn
			])
		]);
	},

	render: function(data) {
		var self = this;
		chordUI.ensureStyles();

		data = data || {};
		var groups = Array.isArray(data.groups) ? data.groups : normalizeGroups(data.groups);

		var activeCore = trim(uci.get('chord', 'global', 'core')).toLowerCase();
		var m = new form.Map('chord', _('Tailscale Userspace Access'),
			_('Configure userspace tailnet access via optional chord-tsnet (supports MagicDNS, accepting remote subnet routes, using remote exit nodes, dialer proxy, and loopback inbound ports; does not advertise local subnet routes or act as an exit node—use standalone tailscale for that).'));
		if (activeCore === 'mihomo') {
			m.description = E('div', { 'class': 'alert-message warning' },
				_('Built-in Tailscale (mesh.tailscale, /usr/bin/libconcord_tsnet.so, and TAILSCALE outbound) is Concord-exclusive and disabled while global.core is set to mihomo. Switch back to concord in Overview to use this feature.'));
		}

		var s = m.section(form.NamedSection, 'tailscale', 'tailscale', activeCore === 'mihomo' ? _('Tailscale Settings (Disabled on Mihomo)') : _('Tailscale Settings'));
		s.addremove = false;

		s.tab('basic', _('Basic Settings'));
		s.tab('advanced', _('Advanced & Inbound'));

		var o;

		/* Tab 1: Basic Settings */
		o = s.taboption('basic', form.Flag, 'enabled', _('Enable Tailscale'),
			_('Enable userspace Tailscale access through chord-tsnet.'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'hostname', _('Hostname'),
			_('Hostname advertised on the tailnet. Leave empty to use the router default.'));
		o.placeholder = 'openwrt-chord';
		o.rmempty = true;

		o = s.taboption('basic', form.Value, 'auth_key', _('Authentication Key'),
			_('Pre-auth key for unattended login. Leave empty to authenticate through the interactive login URL shown after the service starts.'));
		o.password = true;
		o.placeholder = 'tskey-auth-...';
		o.rmempty = true;

		o = s.taboption('basic', form.Value, 'control_url', _('Control Server URL'),
			_('Optional custom control server URL for Headscale or self-hosted control planes. Leave empty to use the default Tailscale control server.'));
		o.placeholder = 'https://headscale.example.com';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			return validControlUrl(value);
		};

		o = s.taboption('basic', form.Flag, 'accept_routes', _('Accept Routes'),
			_('Accept subnet routes advertised by other nodes on the tailnet.'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'exit_node', _('Exit Node'),
			_('Exit node to route traffic through, for example auto:any or a node name. Leave empty to disable exit node use.'));
		o.placeholder = 'auto:any';
		o.rmempty = true;

		o = s.taboption('basic', form.Flag, 'exit_node_allow_lan_access', _('Allow LAN Access with Exit Node'),
			_('Allow access to local LAN devices while routing traffic through a Tailscale exit node.'));
		o.default = '0';
		o.rmempty = false;
		o.depends('exit_node', /^\s*\S/);

		/* Tab 2: Advanced & Inbound */
		o = s.taboption('advanced', form.Flag, 'ephemeral', _('Ephemeral Node'),
			_('Use an ephemeral node that keeps state only in memory and does not persist across restarts.'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('advanced', form.ListValue, 'dialer_proxy', _('Dialer Proxy'),
			_('Outbound proxy group used by the Tailscale dialer. Direct connects without the Chord proxy.'));
		o.value('', _('Direct'));
		groups.forEach(function(g) {
			if (trim(g).toUpperCase() !== 'TAILSCALE')
				o.value(g, g);
		});
		var currentDialer = trim(uci.get('chord', 'tailscale', 'dialer_proxy'));
		if (currentDialer && currentDialer.toUpperCase() !== 'TAILSCALE' && groups.indexOf(currentDialer) < 0)
			o.value(currentDialer, currentDialer);
		o.default = '';
		o.rmempty = false;

		o = s.taboption('advanced', form.DynamicList, 'inbound_tcp', _('Inbound TCP Ports'),
			_('TCP ports exposed on the Tailnet interface to router loopback. Port range 2-65535; TCP port 1 is reserved for Tailscale PeerAPI.'));
		o.placeholder = '22';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			return validInboundTcp(value);
		};

		o = s.taboption('advanced', form.DynamicList, 'inbound_udp', _('Inbound UDP Ports'),
			_('UDP ports exposed on the Tailnet interface to router loopback. Port range 1-65535.'));
		o.placeholder = '5353';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			return validInboundUdp(value);
		};

		o = s.taboption('advanced', form.Value, 'interface_name', _('Egress Interface Name'),
			_('Optional router outbound interface name for Tailscale traffic (leave empty to follow default routing).'));
		o.placeholder = 'pppoe-wan';
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'routing_mark', _('Routing Mark'),
			_('Optional firewall routing mark override for Tailscale traffic (leave empty to inherit Chord global mark).'));
		o.datatype = 'uinteger';
		o.placeholder = '';
		o.rmempty = true;

		this.statusHost = E('div', { 'class': 'cbi-section' });
		this.logsSection = this.buildLogsSection();
		this._statusSig = null;
		this._logsSig = null;
		this.updateStatus(data.status || {});

		poll.add(function() {
			return self.refreshStatus();
		}, 5);

		return m.render().then(function(node) {
			if (node && node.classList)
				node.classList.add('chord-tailscale-view');

			var description = null;
			var footer = null;
			for (var i = 0; i < node.children.length; i++) {
				var child = node.children[i];
				if (!description && child.classList && child.classList.contains('cbi-map-descr'))
					description = child;
				if (child.classList && child.classList.contains('cbi-page-actions'))
					footer = child;
			}

			if (description && description.nextSibling)
				node.insertBefore(self.statusHost, description.nextSibling);
			else if (description)
				node.appendChild(self.statusHost);
			else
				node.insertBefore(self.statusHost, node.firstChild);

			if (footer)
				node.insertBefore(self.logsSection, footer);
			else
				node.appendChild(self.logsSection);

			return node;
		});
	}
});
