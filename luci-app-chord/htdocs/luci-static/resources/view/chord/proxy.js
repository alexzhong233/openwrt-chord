'use strict';

'require view';
'require form';
'require uci';
'require network';
'require rpc';
'require chord.ui as chordUI';

var callGetIdentifiers = rpc.declare({
	object: 'luci.chord',
	method: 'get_identifiers',
	expect: {}
});

function trim(s) {
	return String(s == null ? '' : s).trim();
}

function normalizeIdentifierList(list) {
	var out = [];

	if (!list)
		return out;

	if (!Array.isArray(list)) {
		if (typeof list === 'object') {
			list = Object.keys(list).map(function(k) {
				var v = list[k];
				if (typeof v === 'string' || typeof v === 'number')
					return /^\d+$/.test(k) ? String(v) : k;
				return k;
			});
		} else {
			list = String(list).split(/[\s,]+/);
		}
	}

	list.forEach(function(item) {
		var val = '';
		if (item == null)
			return;
		if (typeof item === 'string' || typeof item === 'number') {
			val = String(item);
		} else if (typeof item === 'object') {
			if (item.value != null)
				val = String(item.value);
			else if (item.path != null)
				val = String(item.path);
			else if (item.name != null)
				val = String(item.name);
			else if (item.id != null)
				val = String(item.id);
		}
		val = trim(val);
		if (val && out.indexOf(val) < 0)
			out.push(val);
	});

	return out;
}

function normalizeNetworks(networks) {
	var out = [];
	var names = [];

	if (Array.isArray(networks)) {
		networks.forEach(function(net) {
			var name = '';
			if (!net)
				return;
			if (typeof net === 'string')
				name = net;
			else if (typeof net.getName === 'function')
				name = net.getName();
			else
				name = net.name || net['.name'] || net.interface || net.ifname || '';
			name = trim(name);
			if (name && name !== 'loopback' && names.indexOf(name) < 0) {
				names.push(name);
				out.push(name);
			}
		});
	} else if (networks && typeof networks === 'object') {
		Object.keys(networks).forEach(function(key) {
			var net = networks[key] || {};
			var name = trim(net.name || net['.name'] || key);
			if (name && name !== 'loopback' && names.indexOf(name) < 0) {
				names.push(name);
				out.push(name);
			}
		});
	}

	out.sort();
	return out;
}

function normalizeHostHints(raw) {
	var map = (raw && raw.hosts && typeof raw.hosts === 'object') ? raw.hosts : raw;
	var macs = [];
	var ips = [];
	var seenMac = {};
	var seenIp = {};

	function addMac(mac, label) {
		mac = trim(mac);
		if (!mac || seenMac[mac])
			return;
		seenMac[mac] = true;
		macs.push({ value: mac, label: label || mac });
	}

	function addIp(ip, label) {
		ip = trim(ip);
		if (!ip || seenIp[ip])
			return;
		seenIp[ip] = true;
		ips.push({ value: ip, label: label || ip });
	}

	function consume(macKey, info) {
		info = info || {};
		var mac = trim(info.mac || info.macaddr || macKey);
		var name = trim(info.name || info.hostname || '');
		if (mac && /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/.test(mac))
			addMac(mac, name ? name + ' (' + mac + ')' : mac);

		var v4 = info.ipaddrs || info.ipv4 || info.ip || [];
		var v6 = info.ip6addrs || info.ipv6 || [];
		if (!Array.isArray(v4))
			v4 = [v4];
		if (!Array.isArray(v6))
			v6 = [v6];
		v4.concat(v6).forEach(function(addr) {
			addr = trim(addr);
			if (addr)
				addIp(addr, name ? addr + ' (' + name + ')' : addr);
		});
	}

	if (Array.isArray(map)) {
		map.forEach(function(item) {
			if (!item)
				return;
			consume(item.mac || item.macaddr || '', item);
		});
	} else if (map && typeof map === 'object') {
		Object.keys(map).forEach(function(key) {
			var info = map[key];
			if (typeof info === 'string')
				info = { name: info };
			consume(key, info);
		});
	}

	return { macs: macs, ips: ips };
}

function normalizeIdentifiers(raw) {
	raw = raw || {};
	return {
		cgroups: normalizeIdentifierList(raw.cgroups),
		users: normalizeIdentifierList(raw.users),
		groups: normalizeIdentifierList(raw.groups)
	};
}

function addChoices(option, items) {
	var list = Array.isArray(items) ? items : [];
	var seen = {};
	list.forEach(function(item) {
		var value = '';
		var label = '';
		if (item && typeof item === 'object') {
			value = trim(item.value != null ? item.value : item.name);
			label = trim(item.label != null ? item.label : value);
		} else {
			value = trim(item);
			label = value;
		}
		if (!value || seen[value])
			return;
		seen[value] = true;
		option.value(value, label);
	});
}

function readExistingAclValues(field) {
	var values = [];
	var sections = uci.sections('chord', 'acl') || [];
	if (!Array.isArray(sections))
		sections = [];
	sections.forEach(function(sec) {
		var raw = sec && sec[field] != null ? String(sec[field]) : '';
		raw = trim(raw);
		if (raw) {
			if (values.indexOf(raw) < 0)
				values.push(raw);
			raw.split(/[\s,]+/).forEach(function(part) {
				part = trim(part);
				if (part && values.indexOf(part) < 0)
					values.push(part);
			});
		}
	});
	return values;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('chord'),
			network.getNetworks(),
			network.getHostHints(),
			L.resolveDefault(callGetIdentifiers())
		]).then(function(res) {
			return {
				networks: normalizeNetworks(res[1]),
				hosts: normalizeHostHints(res[2]),
				identifiers: normalizeIdentifiers(res[3])
			};
		});
	},

	render: function(data) {
		chordUI.ensureStyles();

		data = data || {};
		var networks = Array.isArray(data.networks) ? data.networks : normalizeNetworks(data.networks);
		var hosts = (data.hosts && Array.isArray(data.hosts.macs)) ? data.hosts : normalizeHostHints(data.hosts);
		var identifiers = data.identifiers && typeof data.identifiers === 'object'
			? normalizeIdentifiers(data.identifiers)
			: normalizeIdentifiers({});

		var m = new form.Map('chord', _('Chord Transparent Proxy'),
			_('Configure nftables transparent proxy mode (TCP/UDP Redirect or TPROXY), IPv4/IPv6 dual stack, LAN / WireGuard inbound interfaces, Mainland China IP bypass, local service exclusions, and device access control.'));

		var s = m.section(form.NamedSection, 'proxy', 'proxy', _('Transparent Proxy Data Plane'));
		s.addremove = false;

		s.tab('basic', _('Basic Forwarding'));
		s.tab('inbound', _('Inbound Interfaces'));
		s.tab('bypass', _('Router & Bypass'));
		s.tab('acl', _('Device Access Control'));

		var o;

		/* Tab 1: Basic Forwarding */
		o = s.taboption('basic', form.ListValue, 'tcp_mode', _('TCP Forwarding Mode'),
			_('Disabled: no TCP transparent proxy. Redirect NAT (recommended): natively compatible with Qualcomm NSS hardware acceleration, UU accelerator, and WireGuard. TPROXY: supports TCP transparent proxy and requires policy routing.'));
		o.value('disabled', _('Disable'));
		o.value('redirect', _('Redirect NAT (recommended)'));
		o.value('tproxy', _('TPROXY'));
		o.default = 'redirect';
		o.rmempty = false;

		o = s.taboption('basic', form.ListValue, 'udp_mode', _('UDP Forwarding Mode'),
			_('Disabled is recommended for NSS / Redirect setups. TPROXY enables UDP transparent proxy and requires policy routing.'));
		o.value('disabled', _('Disable (recommended for NSS / Redirect)'));
		o.value('tproxy', _('TPROXY'));
		o.default = 'disabled';
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'redir_port', _('Redirect Port'));
		o.datatype = 'port';
		o.placeholder = _('7891');
		o.default = '7891';
		o.depends('tcp_mode', 'redirect');

		o = s.taboption('basic', form.Value, 'tproxy_port', _('TPROXY Port'));
		o.datatype = 'port';
		o.placeholder = _('7892');
		o.default = '7892';
		o.depends('tcp_mode', 'tproxy');
		o.depends('udp_mode', 'tproxy');

		o = s.taboption('basic', form.Value, 'mixed_port', _('Mixed Proxy Port (HTTP/SOCKS5)'));
		o.datatype = 'port';
		o.placeholder = _('7890');
		o.default = '7890';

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

		o = s.taboption('basic', form.Value, 'tproxy_mark', _('TPROXY Firewall Mark (fwmark)'),
			_('fwmark used by TPROXY packets and policy routing.'));
		o.placeholder = _('0x2334');
		o.default = '0x2334';
		o.depends('tcp_mode', 'tproxy');
		o.depends('udp_mode', 'tproxy');

		o = s.taboption('basic', form.Value, 'tproxy_table', _('TPROXY Routing Table Number'),
			_('Routing table number used by TPROXY policy routing.'));
		o.datatype = 'range(1,252)';
		o.placeholder = _('233');
		o.default = '233';
		o.depends('tcp_mode', 'tproxy');
		o.depends('udp_mode', 'tproxy');

		/* Tab 2: Inbound Interfaces */
		o = s.taboption('inbound', form.DynamicList, 'lan_inbound_interface', _('Inbound Interfaces (LAN / WireGuard)'),
			_('Leave empty to proxy only lan (br-lan) by default. To include WireGuard (e.g. wg0) or other internal interfaces, add logical network or device names here (keep lan as well).'));
		o.placeholder = _('lan / wg0');
		o.rmempty = true;
		addChoices(o, networks);

		/* Tab 3: Router & Bypass */
		o = s.taboption('bypass', form.Flag, 'router_proxy', _('Proxy Router Local Traffic'),
			_('Non-exempt traffic from the router itself also goes through the transparent proxy (services in bypass_cgroup are excluded automatically).'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('bypass', form.Flag, 'china_ip_bypass', _('Bypass Mainland China IP'),
			_('Traffic to Mainland China IP ranges goes directly through your WAN connection instead of being proxied, keeping full download speed and hardware acceleration.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('bypass', form.DynamicList, 'bypass_cgroup', _('Bypass Local Service cgroups (cgroupv2)'),
			_('Nikki-style local service exclusions. Router services under these cgroupv2 paths bypass the transparent proxy and DNS hijacking (e.g. services/chord, services/tailscale).'));
		o.placeholder = _('services/chord');
		o.rmempty = true;
		addChoices(o, identifiers.cgroups);

		o = s.taboption('bypass', form.DynamicList, 'bypass_user', _('Bypass Local Users'),
			_('Nikki-style local service exclusions. Traffic from these local users bypasses the transparent proxy and DNS hijacking.'));
		o.placeholder = _('root');
		o.rmempty = true;
		addChoices(o, identifiers.users);

		o = s.taboption('bypass', form.DynamicList, 'bypass_group', _('Bypass Local Groups'),
			_('Nikki-style local service exclusions. Traffic from these local groups bypasses the transparent proxy and DNS hijacking.'));
		o.placeholder = _('root');
		o.rmempty = true;
		addChoices(o, identifiers.groups);

		/* Tab 4: Device Access Control */
		o = s.taboption('acl', form.ListValue, 'access_control_mode', _('Device Access Control Mode'),
			_('All: all LAN devices use the proxy. Whitelist: only listed devices use the proxy. Blacklist: listed devices bypass the proxy and go direct.'));
		o.value('all', _('All Devices'));
		o.value('whitelist', _('Whitelist (only listed devices)'));
		o.value('blacklist', _('Blacklist (listed devices bypass proxy)'));
		o.default = 'all';
		o.rmempty = false;

		o = s.taboption('acl', form.SectionValue, '_acl_section', form.TableSection, 'acl',
			_('Per-Device Fine-Grained ACL Rules'),
			_('Select devices from detected LAN hosts. MAC and IP choices are populated from network host hints.'));
		var acl = o.subsection;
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

		o = acl.option(form.ListValue, 'mac', _('MAC Address'),
			_('Select a detected LAN host by MAC address.'));
		o.placeholder = _('aa:bb:cc:dd:ee:ff');
		o.rmempty = true;
		addChoices(o, hosts.macs);
		readExistingAclValues('mac').forEach(function(v) {
			if (!hosts.macs.some(function(h) { return h.value === v; }))
				o.value(v, v);
		});

		o = acl.option(form.ListValue, 'ip', _('IP Address'),
			_('Select a detected LAN host by IPv4/IPv6 address.'));
		o.placeholder = _('192.168.1.100');
		o.rmempty = true;
		addChoices(o, hosts.ips);
		readExistingAclValues('ip').forEach(function(v) {
			if (!hosts.ips.some(function(h) { return h.value === v; }))
				o.value(v, v);
		});

		return m.render().then(function(node) {
			if (node && node.classList)
				node.classList.add('chord-proxy-view');
			return node;
		});
	}
});
