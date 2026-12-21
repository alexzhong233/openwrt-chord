'use strict';

'require view';
'require form';

return view.extend({
	render: function() {
		var m = new form.Map('chord', _('Chord Proxy'),
			_('Transparent proxy forwarding mode, dual-stack handling, cgroupv2 exclusions and per-device IP/MAC access control.'));

		var s = m.section(form.NamedSection, 'proxy', 'proxy', _('Transparent Proxy'));
		s.addremove = false;

		var o = s.option(form.ListValue, 'mode', _('Forwarding Mode'),
			_('Redirect uses nftables NAT redirect; TPROXY preserves the original destination address and requires policy routing.'));
		o.value('redirect', _('Redirect (NAT)'));
		o.value('tproxy', _('TPROXY'));
		o.default = 'redirect';
		o.rmempty = false;

		o = s.option(form.Value, 'redir_port', _('Redirect Port'));
		o.datatype = 'port';
		o.placeholder = '7891';
		o.default = '7891';
		o.depends('mode', 'redirect');

		o = s.option(form.Value, 'tproxy_port', _('TPROXY Port'));
		o.datatype = 'port';
		o.placeholder = '7892';
		o.default = '7892';
		o.depends('mode', 'tproxy');

		o = s.option(form.Value, 'mixed_port', _('Mixed Port'));
		o.datatype = 'port';
		o.placeholder = '7890';
		o.default = '7890';

		o = s.option(form.Flag, 'ipv4_proxy', _('Proxy IPv4'),
			_('Enable IPv4 transparent proxy rules.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'ipv6_proxy', _('Proxy IPv6'),
			_('Enable IPv6 transparent proxy rules. Requires allow-lan on the core so listeners bind dual-stack.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'china_ip_bypass', _('Bypass China IPs'),
			_('Skip transparent proxy for destinations in the local @china_ip and @china_ip6 sets.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'sniffer', _('Sniff Traffic'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'router_proxy', _('Proxy Router Traffic'),
			_('Also redirect locally originated router traffic through the core.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'tproxy_mark', _('TPROXY Firewall Mark'));
		o.placeholder = '0x2334';
		o.default = '0x2334';
		o.description = _('fwmark applied to TPROXY packets and policy routing rules.');
		o.depends('mode', 'tproxy');

		o = s.option(form.Value, 'tproxy_table', _('TPROXY Routing Table'));
		o.datatype = 'range(1,252)';
		o.placeholder = '233';
		o.default = '233';
		o.depends('mode', 'tproxy');

		o = s.option(form.DynamicList, 'bypass_cgroup', _('Bypass cgroupv2'),
			_('cgroupv2 paths excluded from transparent proxying (for example services/chord or services/dnsmasq).'));
		o.placeholder = 'services/chord';
		o.rmempty = true;

		o = s.option(form.ListValue, 'access_control_mode', _('Access Control Mode'),
			_('All: proxy every LAN device. Allowlist: only listed devices are proxied. Blocklist: listed devices bypass the proxy.'));
		o.value('all', _('All Devices'));
		o.value('whitelist', _('Allowlist (only listed devices)'));
		o.value('blacklist', _('Blocklist (listed devices bypass)'));
		o.default = 'all';
		o.rmempty = false;

		o = s.option(form.DynamicList, 'access_control_mac', _('Device MAC Addresses'),
			_('MAC addresses used by the allowlist / blocklist rules.'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = s.option(form.DynamicList, 'access_control_ip', _('Device IPv4 Addresses'),
			_('IPv4 addresses or CIDR prefixes used by the allowlist / blocklist rules.'));
		o.placeholder = _('IPv4 address or CIDR');
		o.rmempty = true;

		o = s.option(form.DynamicList, 'access_control_ip6', _('Device IPv6 Addresses'),
			_('IPv6 addresses or prefixes used by the allowlist / blocklist rules.'));
		o.placeholder = _('IPv6 address or prefix');
		o.rmempty = true;

		var acl = m.section(form.GridSection, 'acl', _('Per-Device IP / MAC ACL Sections'));
		acl.addremove = true;
		acl.anonymous = true;
		acl.sortable = true;
		acl.nodescriptions = true;

		o = acl.option(form.Flag, 'enabled', _('Enabled'));
		o.default = '1';
		o.rmempty = false;

		o = acl.option(form.ListValue, 'mode', _('Action'));
		o.value('allow', _('Allow'));
		o.value('deny', _('Deny'));
		o.default = 'allow';
		o.rmempty = false;

		o = acl.option(form.Value, 'mac', _('MAC Addresses'),
			_('Space-separated MAC addresses for this device entry.'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = acl.option(form.Value, 'ip', _('IP Addresses'),
			_('Space-separated IPv4/IPv6 addresses or CIDR prefixes for this device entry.'));
		o.placeholder = _('IPv4/IPv6 address or CIDR');
		o.rmempty = true;

		return m.render();
	}
});
