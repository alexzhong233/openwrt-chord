'use strict';

'require view';
'require poll';
'require dom';
'require ui';
'require chord.rpc as chordRpc';

function formatKb(kb) {
	var n = Number(kb);
	if (!isFinite(n) || n < 0)
		return '0 KB';
	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' MB';
	return Math.round(n) + ' KB';
}

function notify(type, message) {
	ui.addNotification(null, E('p', {}, message), type);
}

function errorText(res, fallback) {
	if (!res)
		return fallback;
	if (res.error)
		return res.error;
	if (res.output)
		return res.output;
	return fallback;
}

return view.extend({
	statusData: null,
	statusNode: null,

	load: function() {
		return chordRpc.callStatus();
	},

	render: function(status) {
		var self = this;

		this.statusData = status || {};

		this.statusNode = E('div', { 'class': 'cbi-section-node' });
		this.updateStatus(this.statusData);

		var buttons = E('div', {
			'style': 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;'
		}, [
			E('button', {
				'class': 'btn cbi-button cbi-button-positive',
				'type': 'button',
				'click': function() { return self.handleAction('start'); }
			}, _('启动')),
			E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'type': 'button',
				'click': function() { return self.handleAction('stop'); }
			}, _('停止')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() { return self.handleAction('restart'); }
			}, _('重启')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() { return self.handleAction('reload'); }
			}, _('热重载 (SIGHUP)')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() { return self.handleOpenUi(); }
			}, _('打开 Zashboard 面板')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() { return self.handleInstallUi(); }
			}, _('下载 / 更新 Zashboard'))
		]);

		poll.add(function() {
			return chordRpc.callStatus().then(function(st) {
				self.statusData = st || {};
				self.updateStatus(self.statusData);
			}, function() {});
		}, 5);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Chord 概览')),
			E('div', { 'class': 'cbi-map-descr' }, _('查看 Concord 代理内核、chord-helper 透明 DNS 探针、当前配置及防火墙运行状态。')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('运行状态')),
				this.statusNode
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('服务控制')),
				buttons
			])
		]);
	},

	buildStatusCards: function(st) {
		var coreRunning = !!(st.concord_running || st.running);
		var helperRunning = !!(st.helper_running || st.chord_helper_running);
		var dns = st.dns || {};
		var proxy = st.proxy || {};
		var version = st.concord_version || st.version || '';
		var activeProfile = st.active_profile || '';
		var uiReady = !!st.ui_ready;
		var uiSource = st.ui_source || '';
		var nftActive = !!st.nft_active;

		function row(label, value) {
			return E('div', { 'style': 'margin:2px 0;' }, [
				E('span', { 'style': 'opacity:0.75;' }, label + '：'),
				E('strong', {}, value)
			]);
		}

		function card(title, rows) {
			return E('div', {
				'style': 'border:1px solid rgba(128,128,128,0.35);border-radius:6px;padding:10px 12px;'
			}, [E('h4', { 'style': 'margin:0 0 6px 0;' }, title)].concat(rows));
		}

		var cards = [
			card(_('代理内核 (concord)'), [
				row(_('运行状态'), coreRunning ? _('运行中') : _('已停止')),
				row(_('PID'), st.concord_pid != null ? String(st.concord_pid) : (st.pid != null ? String(st.pid) : '-')),
				row(_('内存占用 (RSS)'), formatKb(st.concord_rss_kb != null ? st.concord_rss_kb : st.rss_kb))
			]),
			card(_('DNS 探针 (chord-helper)'), [
				row(_('运行状态'), helperRunning ? _('运行中') : _('已停止')),
				row(_('PID'), st.helper_pid != null ? String(st.helper_pid) : '-'),
				row(_('内存占用 (RSS)'), formatKb(st.helper_rss_kb))
			]),
			card(_('版本与配置'), [
				row(_('Concord 版本'), version !== '' ? version : _('未知')),
				row(_('当前配置'), activeProfile !== '' ? activeProfile : _('未选择')),
				row(_('启用开关'), st.enabled ? _('已启用') : _('已禁用'))
			]),
			card(_('DNS 与透明代理'), [
				row(_('DNS 模式'), (dns.access_mode || st.dns_access_mode || 'dnat') + ' / ' + (dns.mode || 'managed')),
				row(_('代理模式'), proxy.mode || st.proxy_mode || 'redirect'),
				row(_('总内存占用 (RSS)'), formatKb(st.memory_rss_kb))
			]),
			card(_('面板与防火墙'), [
				row(_('Zashboard 面板'), uiReady ? _('已就绪') : _('未安装')),
				row(_('面板目录'), uiSource !== '' ? uiSource : '-'),
				row(_('nftables'), nftActive ? ((st.nft_table || 'inet chord') + ' ' + _('已加载')) : _('未加载'))
			])
		];

		return E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;'
		}, cards);
	},

	updateStatus: function(st) {
		if (!this.statusNode)
			return;
		dom.content(this.statusNode, this.buildStatusCards(st || {}));
	},

	refreshStatus: function() {
		var self = this;
		return chordRpc.callStatus().then(function(st) {
			self.statusData = st || {};
			self.updateStatus(self.statusData);
			return self.statusData;
		}, function(err) {
			notify('error', _('Failed to refresh status: ') + (err && err.message ? err.message : ''));
			return self.statusData;
		});
	},

	handleAction: function(action) {
		var self = this;
		return chordRpc.callServiceAction(action).then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Service action failed: ') + errorText(res, action));
			} else {
				notify('info', _('Service action completed: ') + action);
			}
			return self.refreshStatus();
		}, function(err) {
			notify('error', _('Service action failed: ') + (err && err.message ? err.message : ''));
			return self.refreshStatus();
		});
	},

	handleInstallUi: function() {
		var self = this;
		return chordRpc.callInstallUi().then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Download / update Zashboard failed: ') + errorText(res, ''));
			} else {
				notify('info', _('Zashboard downloaded to /etc/chord/ui'));
			}
			return self.refreshStatus();
		}, function(err) {
			notify('error', _('Download / update Zashboard failed: ') + (err && err.message ? err.message : ''));
			return self.refreshStatus();
		});
	},

	buildUiUrl: function(st) {
		var listen = (st && st.api_listen) ? String(st.api_listen) : '0.0.0.0:9090';
		var host = '';
		var port = '9090';

		if (listen.charAt(0) === '[') {
			var close = listen.indexOf(']');
			if (close > 0) {
				host = listen.substring(1, close);
				var rest = listen.substring(close + 1);
				if (rest.charAt(0) === ':')
					port = rest.substring(1);
			}
		} else {
			var sep = listen.lastIndexOf(':');
			if (sep >= 0) {
				host = listen.substring(0, sep);
				port = listen.substring(sep + 1);
			} else {
				host = listen;
			}
		}

		if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
			port = '9090';

		if (!host || host === '0.0.0.0' || host === '::')
			host = window.location.hostname || '127.0.0.1';

		if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
			host = '[' + host + ']';

		return 'http://' + host + ':' + port + '/ui/';
	},

	openUi: function(st) {
		var url = this.buildUiUrl(st);
		window.open(url, '_blank', 'noopener');
		return url;
	},

	handleOpenUi: function() {
		var self = this;
		var st = this.statusData || {};

		if (st.ui_ready) {
			this.openUi(st);
			return Promise.resolve();
		}

		notify('info', _('Zashboard is not installed yet, downloading on demand...'));
		return chordRpc.callInstallUi().then(function(res) {
			res = res || {};
			if (res.ok === false || res.error) {
				notify('error', _('Download Zashboard failed: ') + errorText(res, ''));
				return null;
			}
			return chordRpc.callStatus();
		}, function(err) {
			notify('error', _('Download Zashboard failed: ') + (err && err.message ? err.message : ''));
			return null;
		}).then(function(next) {
			if (!next)
				return self.refreshStatus();
			self.statusData = next;
			self.updateStatus(next);
			if (next.ui_ready) {
				self.openUi(next);
			} else {
				notify('error', _('Zashboard is not ready after download'));
			}
			return next;
		});
	}
});
