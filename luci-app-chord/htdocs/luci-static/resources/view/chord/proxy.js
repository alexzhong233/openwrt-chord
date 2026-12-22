'use strict';

'require view';
'require form';

return view.extend({
	render: function() {
		var m = new form.Map('chord', _('Chord 透明代理'),
			_('配置 nftables 透明代理模式（Redirect / TPROXY）、IPv4/IPv6 双栈、LAN / WireGuard 入站接口、@china_ip 旁路、cgroupv2 排除及设备访问控制。'));

		var s = m.section(form.NamedSection, 'proxy', 'proxy', _('透明代理数据面'));
		s.addremove = false;

		var o = s.option(form.ListValue, 'mode', _('转发模式'),
			_('Redirect（推荐，TCP-only）：原生兼容高通 NSS 硬件加速、UU 加速器与 WireGuard；TPROXY：支持 TCP+UDP 透明代理，需要策略路由。'));
		o.value('redirect', _('Redirect（NAT，推荐）'));
		o.value('tproxy', _('TPROXY（TCP+UDP）'));
		o.default = 'redirect';
		o.rmempty = false;

		o = s.option(form.Value, 'redir_port', _('Redirect 端口'));
		o.datatype = 'port';
		o.placeholder = '7891';
		o.default = '7891';
		o.depends('mode', 'redirect');

		o = s.option(form.Value, 'tproxy_port', _('TPROXY 端口'));
		o.datatype = 'port';
		o.placeholder = '7892';
		o.default = '7892';
		o.depends('mode', 'tproxy');

		o = s.option(form.Value, 'mixed_port', _('混合代理端口 (HTTP/SOCKS5)'));
		o.datatype = 'port';
		o.placeholder = '7890';
		o.default = '7890';

		o = s.option(form.DynamicList, 'lan_inbound_interface', _('入站接口（LAN / WireGuard）'),
			_('留空则默认仅代理 lan（br-lan）。如需让 WireGuard（如 wg0）或其他内网接口也走透明代理，在此手动添加逻辑网络名或网卡名（注意同时保留 lan）。'));
		o.placeholder = 'lan / wg0';
		o.rmempty = true;

		o = s.option(form.Flag, 'ipv4_proxy', _('代理 IPv4'),
			_('启用 IPv4 透明代理规则。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'ipv6_proxy', _('代理 IPv6'),
			_('启用 IPv6 透明代理规则（内核已默认 allow-lan 双栈监听）。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'china_ip_bypass', _('中国 IP 旁路 (@china_ip)'),
			_('目标命中本地 @china_ip / @china_ip6 集合时直接绕过代理走 WAN 直连，保留硬件加速满速体验。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'sniffer', _('启用流量嗅探 (Sniffer)'),
			_('嗅探 HTTP Host 与 TLS SNI 域名，提高透明代理分流准确度。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'router_proxy', _('代理路由器本机流量'),
			_('路由器自身发起的非豁免流量也走透明代理（已自动排除 bypass_cgroup 中的服务）。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'tproxy_mark', _('TPROXY 防火墙标记 (fwmark)'));
		o.placeholder = '0x2334';
		o.default = '0x2334';
		o.description = _('TPROXY 数据包与策略路由使用的 fwmark。');
		o.depends('mode', 'tproxy');

		o = s.option(form.Value, 'tproxy_table', _('TPROXY 路由表编号'));
		o.datatype = 'range(1,252)';
		o.placeholder = '233';
		o.default = '233';
		o.depends('mode', 'tproxy');

		o = s.option(form.DynamicList, 'bypass_cgroup', _('排除本机服务 (cgroupv2)'),
			_('以下 cgroupv2 路径下的路由器本机服务不走透明代理与 DNS 劫持（如 services/chord、services/tailscale、services/uuplugin/uuplugin）。'));
		o.placeholder = 'services/chord';
		o.rmempty = true;

		o = s.option(form.ListValue, 'access_control_mode', _('设备访问控制模式'),
			_('全部代理：所有局域网设备均走代理；白名单：仅列表内设备走代理；黑名单：列表内设备绕过代理直连。'));
		o.value('all', _('全部设备'));
		o.value('whitelist', _('白名单（仅代理列表内设备）'));
		o.value('blacklist', _('黑名单（列表内设备绕过代理）'));
		o.default = 'all';
		o.rmempty = false;

		o = s.option(form.DynamicList, 'access_control_mac', _('设备 MAC 列表'),
			_('白名单 / 黑名单匹配的 MAC 地址。'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = s.option(form.DynamicList, 'access_control_ip', _('设备 IPv4 列表'),
			_('白名单 / 黑名单匹配的 IPv4 地址或网段。'));
		o.placeholder = _('IPv4 地址或 CIDR');
		o.rmempty = true;

		o = s.option(form.DynamicList, 'access_control_ip6', _('设备 IPv6 列表'),
			_('白名单 / 黑名单匹配的 IPv6 地址或前缀。'));
		o.placeholder = _('IPv6 地址或前缀');
		o.rmempty = true;

		var acl = m.section(form.GridSection, 'acl', _('按设备精细 ACL 规则'));
		acl.addremove = true;
		acl.anonymous = true;
		acl.sortable = true;
		acl.nodescriptions = true;

		o = acl.option(form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.rmempty = false;

		o = acl.option(form.ListValue, 'mode', _('动作'));
		o.value('allow', _('代理 (Allow)'));
		o.value('deny', _('绕过 (Deny)'));
		o.default = 'allow';
		o.rmempty = false;

		o = acl.option(form.Value, 'mac', _('MAC 地址'),
			_('多个 MAC 地址用空格分隔。'));
		o.placeholder = 'aa:bb:cc:dd:ee:ff';
		o.rmempty = true;

		o = acl.option(form.Value, 'ip', _('IP 地址 / 网段'),
			_('多个 IPv4/IPv6 地址或网段用空格分隔。'));
		o.placeholder = _('IPv4/IPv6 地址或 CIDR');
		o.rmempty = true;

		return m.render();
	}
});
