'use strict';

'require baseclass';

var STYLE_ID = 'chord-ui-style';

var STYLE_CSS = [
	'ul.cbi-tabmenu { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 0 10px 0; padding: 0; border-bottom: 1px solid rgba(128,128,128,0.3); }',
	'ul.cbi-tabmenu li.cbi-tab, ul.cbi-tabmenu li.cbi-tab-disabled { list-style: none; padding: 6px 12px; margin: 0 2px -1px 0; font-size: 94%; cursor: pointer; border: 1px solid transparent; border-bottom: none; border-radius: 4px 4px 0 0; user-select: none; }',
	'ul.cbi-tabmenu li.cbi-tab { font-weight: 600; background: rgba(128,128,128,0.10); border-color: rgba(128,128,128,0.3); color: inherit; }',
	'ul.cbi-tabmenu li.cbi-tab-disabled { opacity: 0.72; color: inherit; }',
	'ul.cbi-tabmenu li.cbi-tab-disabled:hover { opacity: 1; background: rgba(128,128,128,0.06); }',
	'.chord-tab-panes { margin-top: 2px; }',
	'.chord-tab-pane { min-width: 0; }',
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
	'.chord-badge-allow, .chord-badge-ok, .chord-badge-green { background: rgba(46,125,50,0.14); color: #1b5e20; border-color: rgba(46,125,50,0.35); }',
	'.chord-badge-direct, .chord-badge-blue { background: rgba(21,101,192,0.13); color: #0d47a1; border-color: rgba(21,101,192,0.35); }',
	'.chord-badge-proxy, .chord-badge-purple { background: rgba(106,27,154,0.12); color: #4a148c; border-color: rgba(106,27,154,0.32); }',
	'.chord-badge-block, .chord-badge-error, .chord-badge-red { background: rgba(183,28,28,0.12); color: #8e0000; border-color: rgba(183,28,28,0.32); }',
	'.chord-badge-addon, .chord-badge-teal { background: rgba(0,105,92,0.12); color: #004d40; border-color: rgba(0,105,92,0.32); }',
	'.chord-badge-builtin, .chord-badge-neutral, .chord-badge-gray { background: rgba(128,128,128,0.14); color: #555; border-color: rgba(128,128,128,0.32); }',
	'.chord-badge-warning, .chord-badge-amber { background: rgba(180,83,9,0.14); color: #92400e; border-color: rgba(180,83,9,0.35); }',
	'.chord-muted { opacity: 0.72; font-size: 92%; }',
	'@media (prefers-color-scheme: dark) {',
	'  .chord-badge-allow, .chord-badge-ok, .chord-badge-green { color: #a5d6a7; }',
	'  .chord-badge-direct, .chord-badge-blue { color: #90caf9; }',
	'  .chord-badge-proxy, .chord-badge-purple { color: #ce93d8; }',
	'  .chord-badge-block, .chord-badge-error, .chord-badge-red { color: #ef9a9a; }',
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
	'.chord-proxy-view ul.cbi-tabmenu { margin-top: 2px; }',
	'.chord-proxy-view input.cbi-input-text { max-width: 360px; width: 100%; box-sizing: border-box; }',
	'.chord-proxy-view input[name$=".redir_port"], .chord-proxy-view input[name$=".tproxy_port"], .chord-proxy-view input[name$=".mixed_port"], .chord-proxy-view input[name$=".tproxy_mark"], .chord-proxy-view input[name$=".tproxy_table"] { max-width: 110px; }',
	'.chord-proxy-view .table input.cbi-input-text { max-width: 240px; }',
	'.chord-proxy-view .table select.cbi-input-select { max-width: 160px; width: 100%; box-sizing: border-box; }'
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
		var tabList = E('ul', { 'class': 'cbi-tabmenu chord-tabmenu', 'role': 'tablist' });
		var paneHost = hasPanes ? E('div', { 'class': 'chord-tab-panes' }) : null;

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
			var li = E('li', {
				'class': (key === current) ? 'cbi-tab' : 'cbi-tab-disabled',
				'role': 'tab',
				'data-tab': key,
				'aria-selected': (key === current) ? 'true' : 'false',
				'tabindex': (key === current) ? '0' : '-1',
				'click': function() {
					if (item.disabled)
						return;
					activate(key);
					if (typeof onChange === 'function')
						onChange(key, item);
				}
			}, itemLabel(item));
			if (item.disabled)
				li.className = 'cbi-tab-disabled';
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
	}
});
