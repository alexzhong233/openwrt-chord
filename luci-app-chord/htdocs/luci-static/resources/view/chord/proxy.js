'use strict';

'require view';
'require form';
'require chord.ui as chordUI';

return view.extend({
	render: function() {
		chordUI.ensureStyles();

		var m = new form.Map('chord', _('Chord Transparent Proxy'),
			_('Configure nftables transparent proxy mode (Redirect / TPROXY), IPv4/IPv6 dual stack, LAN / WireGuard inbound interfaces, @china_ip bypass, cgroupv2 exclusions, and device access control.'));

		var s = m.section(form.NamedSection, 'proxy', 'proxy', _('Transparent Proxy Data Plane'));
		s.addremove = false;

		s.tab('basic', _('Basic Forwarding'));
		s.tab('bypass', _('Routing & Bypass'));
		s.tab('acl', _('Device Access Control'));

		var o;

		o = s.taboption('basic', form.ListValue, 'mode', _('Forwarding Mode'),
			_('Redirect (recommended, TCP-only): natively compatible with Qualcomm NSS hardware acceleration, UU accelerator, and WireGuard. TPROXY: supports TCP+UDP transparent proxy and requires policy routing.'));
		o.value('redirect', _('Redirect (NAT, recommended)'));
		o.value('tproxy', _('TPROXY (TCP+UDP)'));
		o.default = 'redirect';
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'redir_port', _('Redirect Port'));
		o.datatype = 'port';
		o.placeholder = '7891';
		o.default = '7891';
		o.depends('mode', 'redirect');

		o = s.taboption('basic', form.Value, 'tproxy_port', _('TPROXY Port'));
		o.datatype = 'port';
		o.placeholder = '7892';
		o.default = '7892';
		o.depends('mode', 'tproxy');

		o = s.taboption('basic', form.Value, 'mixed_port', _('Mixed Proxy Port (HTTP/SOCKS5)'));
		o.datatype = 'port';
		o.placeholder = '7890';
		o.default = '7890';

		o = s.taboption('basic', form.DynamicList, 'lan_inbound_interface', _('Inbound Interfaces (LAN / WireGuard)'),
			_('Leave empty to proxy only lan (br-lan) by default. To include WireGuard (e.g. wg0) or other internal interfaces, add logical network or device names here (keep lan as well).'));
		o.placeholder = 'lan / wg0';
		o.rmempty = true;

		o = s.taboption('basic', form.Flag, 'ipv4_proxy', _('Proxy IPv4'),
			_('Enable IPv4 transparent proxy rules.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('basic', form.Flag, 'ipv6_proxy', _('Proxy IPv6'),
			_('Enable IPv6 transparent proxy rules (the core listens dual-stack with allow-lan by default).'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('basic', form.Flag, 'sniffer', _('Enable Traffic Sniffer'),
			_('Sniff HTTP Host and TLS SNI domains to improve transparent proxy routing accuracy.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('basic', form.Flag, 'router_proxy', _('Proxy Router Local Traffic'),
			_('Non-exempt traffic from the router itself also goes through the transparent proxy (services in bypass_cgroup are excluded automatically).'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('bypass', form.Flag, 'china_ip_bypass', _('China IP Bypass (@china_ip)'),
			_('Targets matching local @china_ip / @china_ip6 sets bypass the proxy and go direct via WAN, preserving full-speed hardware acceleration.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('bypass', form.DynamicList, 'bypass_cgroup', _('Exclude Local Services (cgroupv2)'),
			_('Router services under these cgroupv2 paths bypass the transparent proxy and DNS hijacking (e.g. services/chord, services/tailscale, services/uuplugin/uuplugin).'));
		o.placeholder = 'services/chord';
		o.rmempty = true;

		o = s.taboption('bypass', form.Value, 'tproxy_mark', _('TPROXY Firewall Mark (fwmark)'));
		o.placeholder = '0x2334';
		o.default = '0x2334';
		o.description = _('fwmark used by TPROXY packets and policy routing.');
		o.depends('mode', 'tproxy');

		o = s.taboption('bypass', form.Value, 'tproxy_table', _('TPROXY Routing Table Number'));
		o.datatype = 'range(1,252)';
		o.placeholder = '233';
		o.default = '233';
		o.depends('mode', 'tproxy');

		o = s.taboption('acl', form.ListValue, 'access_control_mode', _('Device Access Control Mode'),
			_('All: all LAN devices use the proxy. Whitelist: only listed devices use the proxy. Blacklist: listed devices bypass the proxy and go direct.'));
		o.value('all', _('All Devices'));
		o.value('whitelist', _('Whitelist (only listed devices)'));
		o.value('blacklist', _('Blacklist (listed devices bypass proxy)'));
		o.default = 'all';
		o.rmempty = false;

		o = s.taboption('acl', form.DynamicList, 'access_control_mac', _('Device MAC List'),
			_('MAC addresses matched by whitelist / blacklist.'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = s.taboption('acl', form.DynamicList, 'access_control_ip', _('Device IPv4 List'),
			_('IPv4 addresses or subnets matched by whitelist / blacklist.'));
		o.placeholder = _('IPv4 address or CIDR');
		o.rmempty = true;

		o = s.taboption('acl', form.DynamicList, 'access_control_ip6', _('Device IPv6 List'),
			_('IPv6 addresses or prefixes matched by whitelist / blacklist.'));
		o.placeholder = _('IPv6 address or prefix');
		o.rmempty = true;

		var acl = m.section(form.GridSection, 'acl', _('Per-Device Fine-Grained ACL Rules'));
		acl.addremove = true;
		acl.anonymous = true;
		acl.sortable = true;
		acl.nodescriptions = true;

		o = acl.option(form.Flag, 'enabled', _('Enable'));
		o.default = '1';
		o.rmempty = false;

		o = acl.option(form.ListValue, 'mode', _('Action'));
		o.value('allow', _('Proxy (Allow)'));
		o.value('deny', _('Bypass (Deny)'));
		o.default = 'allow';
		o.rmempty = false;

		o = acl.option(form.Value, 'mac', _('MAC Address'),
			_('Separate multiple MAC addresses with spaces.'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = acl.option(form.Value, 'ip', _('IP Address / Subnet'),
			_('Separate multiple IPv4/IPv6 addresses or subnets with spaces.'));
		o.placeholder = _('IPv4/IPv6 address or CIDR');
		o.rmempty = true;

		return m.render().then(function(node) {
			if (node && node.classList)
				node.classList.add('chord-proxy-view');
			return node;
		});
	}
});
