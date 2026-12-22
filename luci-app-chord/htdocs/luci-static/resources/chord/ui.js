'use strict';

'require baseclass';

var STYLE_ID = 'chord-ui-style';

var STYLE_CSS = [
	'.chord-tab-panes { margin-top: 2px; }',
	'.chord-tab-pane { min-width: 0; }',
	'.chord-tab-pane .cbi-section { background: transparent !important; box-shadow: none !important; border: none !important; border-radius: 0 !important; padding: 0 !important; margin: 0 !important; }',
	'.chord-tab-pane > .cbi-section + .cbi-section, .chord-tab-pane > div > .cbi-section + .cbi-section { margin-top: 16px !important; padding-top: 14px !important; border-top: 1px solid rgba(128,128,128,0.22) !important; }',
	'.chord-tab-pane .cbi-value-field { min-width: 0; max-width: 100%; }',
	'.chord-tab-pane .cbi-value-description { overflow-wrap: anywhere; white-space: normal; }',
	'.chord-w-port, .chord-w-short, .chord-w-medium, .chord-w-long, .chord-w-textarea, .chord-w-260 { width: 100%; box-sizing: border-box; }',
	'.chord-w-port { max-width: 110px; }',
	'.chord-w-short { max-width: 240px; }',
	'.chord-w-medium { max-width: 360px; }',
	'.chord-w-long { max-width: 520px; }',
	'.chord-w-textarea { max-width: 620px; }',
	'.chord-w-260 { max-width: 260px; }',
	'tr.chord-row-allow { background: rgba(46,125,50,0.10); }',
	'tr.chord-row-direct { background: rgba(21,101,192,0.09); }',
	'tr.chord-row-proxy { background: rgba(106,27,154,0.09); }',
	'tr.chord-row-block { background: rgba(183,28,28,0.09); }',
	'tr.chord-row-addon { background: rgba(0,105,92,0.09); }',
	'tr.chord-row-builtin { background: rgba(128,128,128,0.07); color: inherit; opacity: 0.88; }',
	'.chord-badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 85%; font-weight: 600; line-height: 1.45; white-space: nowrap; border: 1px solid transparent; }',
	'.chord-badge-allow, .chord-badge-ok, .chord-badge-green, .chord-badge-running { background: rgba(46,125,50,0.14); color: #1b5e20; border-color: rgba(46,125,50,0.35); }',
	'.chord-badge-direct, .chord-badge-blue { background: rgba(21,101,192,0.13); color: #0d47a1; border-color: rgba(21,101,192,0.35); }',
	'.chord-badge-proxy, .chord-badge-purple { background: rgba(106,27,154,0.12); color: #4a148c; border-color: rgba(106,27,154,0.32); }',
	'.chord-badge-block, .chord-badge-error, .chord-badge-red, .chord-badge-stopped { background: rgba(183,28,28,0.12); color: #8e0000; border-color: rgba(183,28,28,0.32); }',
	'.chord-badge-addon, .chord-badge-teal { background: rgba(0,105,92,0.12); color: #004d40; border-color: rgba(0,105,92,0.32); }',
	'.chord-badge-builtin, .chord-badge-neutral, .chord-badge-gray { background: rgba(128,128,128,0.14); color: #555; border-color: rgba(128,128,128,0.32); }',
	'.chord-badge-warning, .chord-badge-amber { background: rgba(180,83,9,0.14); color: #92400e; border-color: rgba(180,83,9,0.35); }',
	'.chord-muted { opacity: 0.72; font-size: 92%; }',
	'@media (prefers-color-scheme: dark) {',
	'  .chord-badge-allow, .chord-badge-ok, .chord-badge-green, .chord-badge-running { color: #a5d6a7; }',
	'  .chord-badge-direct, .chord-badge-blue { color: #90caf9; }',
	'  .chord-badge-proxy, .chord-badge-purple { color: #ce93d8; }',
	'  .chord-badge-block, .chord-badge-error, .chord-badge-red, .chord-badge-stopped { color: #ef9a9a; }',
	'  .chord-badge-addon, .chord-badge-teal { color: #80cbc4; }',
	'  .chord-badge-builtin, .chord-badge-neutral, .chord-badge-gray { color: #bdbdbd; }',
	'  .chord-badge-warning, .chord-badge-amber { color: #fcd34d; }',
	'}',
	'.chord-pager { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }',
	'.chord-pager .btn { padding: 2px 9px; }',
	'.chord-pager-info { font-size: 90%; opacity: 0.8; margin: 0 4px; white-space: nowrap; }',
	'.chord-pager-size-wrap { display: inline-flex; align-items: center; gap: 4px; font-size: 90%; }',
	'.chord-pager-size { max-width: 80px; width: auto; }',
	'.chord-stat-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }',
	'.chord-stat { flex: 1 1 120px; min-width: 120px; padding: 6px 10px; border: 1px solid rgba(128,128,128,0.32); border-radius: 6px; }',
	'.chord-stat-label { font-size: 78%; opacity: 0.75; }',
	'.chord-stat-value { font-size: 125%; font-weight: 600; margin-top: 2px; word-break: break-all; }',
	'.chord-stat-hint { font-size: 76%; opacity: 0.65; margin-top: 2px; }',
	'.chord-filter-buttons { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }',
	'.chord-filter-buttons .btn { padding: 2px 9px; }',
	'.chord-compact-table { width: 100%; border-collapse: collapse; font-size: 92%; }',
	'.chord-compact-table th, .chord-compact-table td { text-align: left; padding: 5px 8px; }',
	'.chord-proxy-view input.cbi-input-text { max-width: 360px; width: 100%; box-sizing: border-box; }',
	'.chord-proxy-view input[name$=".redir_port"], .chord-proxy-view input[name$=".tproxy_port"], .chord-proxy-view input[name$=".mixed_port"], .chord-proxy-view input[name$=".tproxy_mark"], .chord-proxy-view input[name$=".tproxy_table"] { max-width: 110px; }',
	'.chord-proxy-view .table input.cbi-input-text { max-width: 240px; }',
	'.chord-proxy-view .table select.cbi-input-select { max-width: 160px; width: 100%; box-sizing: border-box; }',
	'.chord-toast-stack { position: fixed; top: 18px; right: 18px; z-index: 9999; display: flex; flex-direction: column; gap: 8px; max-width: 420px; width: calc(100vw - 36px); pointer-events: none; }',
	'.chord-toast { pointer-events: auto; display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 8px; background: rgba(255,255,255,0.96); color: #1f2937; border: 1px solid rgba(128,128,128,0.28); border-left: 4px solid #2563eb; box-shadow: 0 8px 24px rgba(0,0,0,0.16); backdrop-filter: blur(8px); font-size: 92%; line-height: 1.45; transition: opacity 0.22s ease, transform 0.22s ease; }',
	'.chord-toast-success { border-left-color: #16a34a; }',
	'.chord-toast-info { border-left-color: #2563eb; }',
	'.chord-toast-warning { border-left-color: #d97706; }',
	'.chord-toast-error { border-left-color: #dc2626; }',
	'.chord-toast-body { flex: 1 1 auto; min-width: 0; word-break: break-word; }',
	'.chord-toast-close { flex: 0 0 auto; border: none; background: transparent; color: inherit; opacity: 0.6; cursor: pointer; font-size: 16px; line-height: 1; padding: 0 2px; }',
	'.chord-toast-close:hover { opacity: 1; }',
	'.chord-toast-leaving { opacity: 0; transform: translateX(16px); }',
	'@media (prefers-color-scheme: dark) {',
	'  .chord-toast { background: rgba(30,34,42,0.96); color: #f3f4f6; border-color: rgba(255,255,255,0.14); box-shadow: 0 8px 28px rgba(0,0,0,0.45); }',
	'}'
].join('\n');

var WIDTH = {
	PORT: '110px',
	SHORT: '240px',
	MEDIUM: '360px',
	LONG: '520px',
	TEXTAREA: '620px',
	tiny: '100px',
	small: '160px',
	medium: '260px',
	wide: '380px'
};

return baseclass.extend({
	WIDTH: WIDTH,

	ensureStyles: function() {
		if (!document || !document.head)
			return;
		if (document.getElementById(STYLE_ID))
			return;
		var style = document.createElement('style');
		style.id = STYLE_ID;
		style.type = 'text/css';
		style.appendChild(document.createTextNode(STYLE_CSS));
		document.head.appendChild(style);
	},

	tabs: function(items, activeKey, onChange) {
		items = Array.isArray(items) ? items : [];
		function itemKey(it) { return it.key != null ? it.key : it.id; }
		function itemLabel(it) { return it.label != null ? it.label : (it.title != null ? it.title : itemKey(it)); }

		var current = activeKey;
		var found = false;
		var hasPanes = false;

		items.forEach(function(it) {
			if (!it) return;
			if (itemKey(it) === current)
				found = true;
			if (it.content !== undefined)
				hasPanes = true;
		});
		if (!found && items.length)
			current = itemKey(items[0]);

		var tabNodes = {};
		var paneNodes = {};
		var tabList = E('ul', { 'class': 'cbi-tabmenu' });
		var paneHost = hasPanes ? E('div', { 'class': 'cbi-section-node cbi-section-node-tabbed chord-tab-panes' }) : null;

		function activate(key) {
			if (!tabNodes[key])
				return;
			Object.keys(tabNodes).forEach(function(k) {
				var active = (k === key);
				tabNodes[k].className = active ? 'cbi-tab' : 'cbi-tab-disabled';
				tabNodes[k].setAttribute('aria-selected', active ? 'true' : 'false');
				tabNodes[k].tabIndex = active ? 0 : -1;
				if (paneNodes[k])
					paneNodes[k].style.display = active ? '' : 'none';
			});
			current = key;
		}

		items.forEach(function(item) {
			if (!item)
				return;
			var key = itemKey(item);
			var anchor = E('a', {
				'href': '#',
				'click': function(ev) {
					ev.preventDefault();
					if (item.disabled)
						return;
					activate(key);
					if (typeof onChange === 'function')
						onChange(key, item);
				}
			}, itemLabel(item));
			var li = E('li', {
				'class': (key === current && !item.disabled) ? 'cbi-tab' : 'cbi-tab-disabled',
				'data-tab': key,
				'role': 'tab',
				'aria-selected': (key === current && !item.disabled) ? 'true' : 'false',
				'tabindex': (key === current && !item.disabled) ? '0' : '-1'
			}, anchor);
			tabNodes[key] = li;
			tabList.appendChild(li);

			if (paneHost) {
				var content = item.content;
				if (typeof content === 'function')
					content = content();
				var pane = E('div', {
					'class': 'chord-tab-pane',
					'role': 'tabpanel',
					'data-pane': key
				}, content != null ? content : []);
				pane.style.display = (key === current) ? '' : 'none';
				paneNodes[key] = pane;
				paneHost.appendChild(pane);
			}
		});

		var root = E('div', { 'class': 'chord-tabs' }, paneHost ? [tabList, paneHost] : [tabList]);
		root._activate = activate;
		return root;
	},

	pager: function(total, page, pageSize, onPage, onPageSize) {
		var sizes = [25, 50, 100];
		if (total && typeof total === 'object') {
			var opts = total;
			total = opts.total;
			page = opts.page;
			pageSize = opts.pageSize;
			onPage = opts.onPage;
			onPageSize = opts.onPageSize;
			if (Array.isArray(opts.pageSizes) && opts.pageSizes.length)
				sizes = opts.pageSizes;
		}
		total = Math.max(0, parseInt(total, 10) || 0);
		pageSize = parseInt(pageSize, 10) || sizes[0] || 25;
		if (sizes.indexOf(pageSize) < 0)
			pageSize = sizes[0] || 25;
		var pageCount = Math.max(1, Math.ceil(total / pageSize));
		var current = Math.min(pageCount, Math.max(1, parseInt(page, 10) || 1));

		function navButton(label, target, enabled) {
			return E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral chord-pager-btn',
				'disabled': enabled ? null : 'disabled',
				'click': function() {
					if (enabled && typeof onPage === 'function')
						onPage(target);
				}
			}, label);
		}

		var sizeSel = E('select', { 'class': 'cbi-input-select chord-pager-size' });
		sizes.forEach(function(n) {
			var opt = E('option', { 'value': String(n) }, String(n));
			if (n === pageSize)
				opt.selected = true;
			sizeSel.appendChild(opt);
		});
		sizeSel.addEventListener('change', function() {
			var nextSize = parseInt(sizeSel.value, 10) || 25;
			if (typeof onPageSize === 'function')
				onPageSize(nextSize);
			else if (typeof onPage === 'function')
				onPage(1);
		});

		return E('div', { 'class': 'chord-pager' }, [
			navButton(_('First'), 1, current > 1),
			navButton(_('Prev'), current - 1, current > 1),
			E('span', { 'class': 'chord-pager-info' },
				_('Page') + ' ' + current + ' / ' + pageCount + ' (' + total + ' ' + _('total') + ')'),
			navButton(_('Next'), current + 1, current < pageCount),
			navButton(_('Last'), pageCount, current < pageCount),
			E('label', { 'class': 'chord-pager-size-wrap' }, [
				_('Per page') + ' ',
				sizeSel
			])
		]);
	},

	badge: function(text, variant) {
		var v = String(variant || 'neutral').replace(/[^a-z0-9_-]/gi, '') || 'neutral';
		return E('span', { 'class': 'chord-badge chord-badge-' + v },
			String(text == null ? '' : text));
	},

	toast: function(message, type, opts) {
		this.ensureStyles();
		opts = opts || {};
		var t = String(type || 'info').toLowerCase();
		if (t !== 'success' && t !== 'warning' && t !== 'error')
			t = 'info';
		var defaultMs = (t === 'error') ? 8000 : (t === 'warning' ? 6000 : 3500);
		var duration = (opts.duration != null) ? Number(opts.duration) : defaultMs;
		var stackId = 'chord-toast-stack';
		var stack = document.getElementById(stackId);
		if (!stack && document.body) {
			stack = E('div', { 'id': stackId, 'class': 'chord-toast-stack', 'role': 'status', 'aria-live': 'polite' });
			document.body.appendChild(stack);
		}
		if (!stack)
			return null;

		if (opts.id) {
			var existing = stack.querySelector('[data-toast-id="' + String(opts.id).replace(/"/g, '') + '"]');
			if (existing && existing.parentNode)
				existing.parentNode.removeChild(existing);
		}

		var item = E('div', {
			'class': 'chord-toast chord-toast-' + t,
			'data-toast-id': opts.id ? String(opts.id) : null
		});

		var timer = null;
		function dismiss() {
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			if (!item.parentNode)
				return;
			item.classList.add('chord-toast-leaving');
			setTimeout(function() {
				if (item.parentNode)
					item.parentNode.removeChild(item);
			}, 230);
		}

		function armTimer() {
			if (duration > 0) {
				if (timer)
					clearTimeout(timer);
				timer = setTimeout(dismiss, duration);
			}
		}

		var closeBtn = E('button', {
			'type': 'button',
			'class': 'chord-toast-close',
			'aria-label': 'Close',
			'click': dismiss
		}, '\u00d7');

		item.appendChild(E('div', { 'class': 'chord-toast-body' }, String(message == null ? '' : message)));
		item.appendChild(closeBtn);
		item.addEventListener('mouseenter', function() {
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
		});
		item.addEventListener('mouseleave', armTimer);

		while (stack.children.length >= 4)
			stack.removeChild(stack.firstChild);
		stack.appendChild(item);
		armTimer();
		item.dismiss = dismiss;
		return item;
	},

	notify: function(type, message, opts) {
		return this.toast(message, type, opts);
	}
});
