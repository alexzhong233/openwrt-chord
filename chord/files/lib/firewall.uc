#!/usr/bin/env ucode
// SPDX-License-Identifier: MIT
//
// Pure ucode generator/manager for the `table inet chord` nftables table.
// Features:
//   - redirect mode (default) or TPROXY mode (proxy.mode = tproxy)
//   - IPv4 and IPv6 transparent proxy rules
//   - @china_ip / @china_ip6 bypass sets (populated from
//     /etc/chord/geodata/china_ip.txt and china_ip6.txt when present)
//   - cgroupv2 exclusions (proxy.bypass_cgroup)
//   - per-device IP/MAC ACL (proxy.access_control_mode + lists / device sections)
//   - dnat mode LAN :53 -> tap port (default 1053) and exclusive_53 local
//     :53 interception, with safe cleanup of policy routing/TProxy rules.

'use strict';

import { readfile, writefile, popen, access, unlink, rename, mkdir, lsdir } from 'fs';
import * as uci from 'uci';

const NFT_TABLE = "chord";
const NFT_DROPIN_DIR = "/etc/chord/nft.d";

function escape_include_path(path) {
	let out = "";
	let str = "" + path;
	for (let i = 0; i < length(str); i++) {
		let c = substr(str, i, 1);
		if (c == "\\" || c == "\"")
			out += "\\";
		out += c;
	}
	return out;
}

function validate_nft_candidate(base_ruleset, dropin_paths, run_dir) {
	if (run_dir == null || run_dir == "")
		run_dir = "/tmp/chord/run";
	mkdir(run_dir, 493);
	let tmp = run_dir + "/dropin-check.nft";
	let text = base_ruleset;
	for (let i = 0; i < length(dropin_paths); i++)
		text += "include \"" + escape_include_path(dropin_paths[i]) + "\"\n";
	if (writefile(tmp, text) == null)
		return { code: 1, output: "failed to write " + tmp };
	let res = run_cmd("nft -c -f " + shquote(tmp));
	unlink(tmp);
	return res;
}

function validate_nft_dropin_isolated(path, run_dir) {
	if (run_dir == null || run_dir == "")
		run_dir = "/tmp/chord/run";
	let data = readfile(path);
	if (data == null)
		return { code: 1, output: "failed to read " + path };
	mkdir(run_dir, 493);
	let tmp = run_dir + "/dropin-check.nft";
	// A drop-in usually declares a full `table inet chord { ... }` block,
	// but plain chain fragments are also accepted when wrapped.
	let variants = [data, "table inet chord_dropin_check {\n" + data + "\n}\n"];
	let last = { code: 1, output: "no validation attempted" };
	for (let i = 0; i < length(variants); i++) {
		if (writefile(tmp, variants[i]) == null)
			return { code: 1, output: "failed to write " + tmp };
		last = run_cmd("nft -c -f " + shquote(tmp));
		if (last.code == 0) {
			unlink(tmp);
			return last;
		}
	}
	unlink(tmp);
	return last;
}

function collect_nft_dropins(dir, run_dir, base_ruleset) {
	let out = [];
	let names = lsdir(dir);
	if (names == null)
		return out;
	let files = [];
	for (let i = 0; i < length(names); i++) {
		let name = "" + names[i];
		if (length(name) < 5 || substr(name, length(name) - 4, 4) != ".nft")
			continue;
		files[length(files)] = name;
	}
	// Deterministic ASCII order regardless of filesystem readdir order.
	for (let i = 0; i < length(files); i++) {
		for (let j = i + 1; j < length(files); j++) {
			if (files[j] < files[i]) {
				let tmp = files[i];
				files[i] = files[j];
				files[j] = tmp;
			}
		}
	}
	for (let i = 0; i < length(files); i++) {
		let full = dir + "/" + files[i];
		let data = readfile(full);
		if (data == null)
			continue;
		if (trim(data) == "")
			continue;
		let res;
		let candidate = [];
		for (let j = 0; j < length(out); j++)
			candidate[length(candidate)] = out[j];
		candidate[length(candidate)] = full;
		if (base_ruleset != null)
			res = validate_nft_candidate(base_ruleset, candidate, run_dir);
		else
			res = validate_nft_dropin_isolated(full, run_dir);
		if (res.code != 0) {
			log_warn("skipping invalid nft drop-in " + full + ": " + trim(res.output));
			continue;
		}
		out[length(out)] = full;
	}
	return out;
}

function log_warn(msg) {
	warn("chord-firewall: " + msg + "\n");
}

function shquote(s) {
	let str = "" + s;
	let out = "'";
	for (let i = 0; i < length(str); i++) {
		let c = substr(str, i, 1);
		if (c == "'")
			out += "'\\''";
		else
			out += c;
	}
	return out + "'";
}

function run_cmd(cmd) {
	let p = popen(cmd + " 2>&1", "r");
	if (!p)
		return { code: 127, output: "" };
	let out = p.read("all");
	let rc = p.close();
	if (out == null)
		out = "";
	return { code: rc, output: out };
}

function as_str(v) {
	if (v == null)
		return "";
	return "" + v;
}

function as_trim(v) {
	return trim(as_str(v));
}

function as_bool(v, def) {
	if (v == null)
		return def;
	let s = as_trim(v);
	if (s == "1" || s == "true" || s == "yes" || s == "on" || s == "TRUE" || s == "YES" || s == "ON")
		return true;
	if (s == "0" || s == "false" || s == "no" || s == "off" || s == "FALSE" || s == "NO" || s == "OFF")
		return false;
	return def;
}

function as_array(v) {
	if (v == null)
		return [];
	if (type(v) == "array")
		return v;
	let s = as_trim(v);
	if (s == "")
		return [];
	return split(s, /[ \t]+/);
}

function opt(section, key, def) {
	if (section == null)
		return def;
	let v = section[key];
	if (v == null || v == "")
		return def;
	if (type(v) == "array")
		return length(v) > 0 ? v[0] : def;
	return v;
}

function opt_list(section, key) {
	if (section == null)
		return [];
	return as_array(section[key]);
}

function lower_ascii(v) {
	let s = "" + v;
	let out = "";
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let code = ord(c);
		if (code >= 65 && code <= 90)
			c = chr(code + 32);
		out += c;
	}
	return out;
}

function collect_ids(proxy, key) {
	let out = [];
	let values = opt_list(proxy, key);
	for (let i = 0; i < length(values); i++) {
		let s = as_trim(values[i]);
		if (s == "")
			continue;
		let n = parse_uint(s, -1, 0, 4294967294);
		if (n < 0) {
			log_warn("skipping invalid " + key + " entry: " + s);
			continue;
		}
		add_unique(out, "" + n);
	}
	return out;
}

function add_unique(arr, value) {
	for (let i = 0; i < length(arr); i++) {
		if (arr[i] == value)
			return;
	}
	arr[length(arr)] = value;
}

function parse_uint(value, def, min, max) {
	let s = as_trim(value);
	if (s == "")
		return def;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c < "0" || c > "9")
			return def;
	}
	let n = int(s);
	if (n < min || n > max)
		return def;
	return n;
}

function is_hex(c) {
	return (c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
}

function hex_lower(c) {
	if (c >= "A" && c <= "F")
		return chr(ord(c) + 32);
	return c;
}

function normalize_mac(value) {
	let s = as_trim(value);
	if (s == "")
		return null;
	let norm = "";
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c == "-")
			norm += ":";
		else if (c == ":" || is_hex(c))
			norm += hex_lower(c);
		else
			return null;
	}
	let parts = split(norm, ":");
	if (length(parts) != 6)
		return null;
	for (let i = 0; i < length(parts); i++) {
		if (length(parts[i]) != 2 || !is_hex(substr(parts[i], 0, 1)) || !is_hex(substr(parts[i], 1, 1)))
			return null;
	}
	let out = "";
	for (let i = 0; i < length(parts); i++) {
		if (i > 0)
			out += ":";
		out += parts[i];
	}
	return out;
}

function valid_ipv4(value) {
	let parts = split(value, "/");
	if (length(parts) > 2)
		return false;
	let octets = split(parts[0], ".");
	if (length(octets) != 4)
		return false;
	for (let i = 0; i < 4; i++) {
		let o = octets[i];
		if (length(o) < 1 || length(o) > 3)
			return false;
		for (let j = 0; j < length(o); j++) {
			let c = substr(o, j, 1);
			if (c < "0" || c > "9")
				return false;
		}
		if (int(o) > 255)
			return false;
	}
	if (length(parts) == 2) {
		let p = parts[1];
		if (length(p) < 1 || length(p) > 2)
			return false;
		for (let j = 0; j < length(p); j++) {
			let c = substr(p, j, 1);
			if (c < "0" || c > "9")
				return false;
		}
		if (int(p) > 32)
			return false;
	}
	return true;
}

function valid_ipv6(value) {
	if (index(value, ":") < 0)
		return false;
	let parts = split(value, "/");
	if (length(parts) > 2)
		return false;
	let addr = parts[0];
	if (addr == "")
		return false;
	for (let i = 0; i < length(addr); i++) {
		let c = substr(addr, i, 1);
		if (!is_hex(c) && c != ":" && c != ".")
			return false;
	}
	if (length(parts) == 2) {
		let p = parts[1];
		if (length(p) < 1 || length(p) > 3)
			return false;
		for (let j = 0; j < length(p); j++) {
			let c = substr(p, j, 1);
			if (c < "0" || c > "9")
				return false;
		}
		if (int(p) > 128)
			return false;
	}
	return true;
}

function valid_token(value) {
	let s = as_trim(value);
	if (s == "" || length(s) > 256)
		return false;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") ||
			(c >= "0" && c <= "9") || c == "_" || c == "-" || c == ".";
		if (!ok)
			return false;
	}
	return true;
}

function valid_mark(value, def) {
	let s = as_trim(value);
	if (s == "")
		return def;
	if (substr(s, 0, 2) == "0x" || substr(s, 0, 2) == "0X") {
		if (length(s) < 3 || length(s) > 18)
			return def;
		for (let i = 2; i < length(s); i++) {
			if (!is_hex(substr(s, i, 1)))
				return def;
		}
		return s;
	}
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (c < "0" || c > "9")
			return def;
	}
	return s;
}

function parse_kv_file(path) {
	let out = {};
	let data = readfile(path);
	if (data == null)
		return out;
	let lines = split(data, "\n");
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == "" || substr(line, 0, 1) == "#")
			continue;
		let eq = index(line, "=");
		if (eq > 0)
			out[trim(substr(line, 0, eq))] = trim(substr(line, eq + 1));
	}
	return out;
}

function get_run_dir(cursor) {
	let global = {};
	if (cursor)
		global = cursor.get_all("chord", "global") ?? {};
	let dir = as_trim(opt(global, "run_dir", "/tmp/chord/run"));
	if (dir == "")
		dir = "/tmp/chord/run";
	return dir;
}

function get_section(cursor, name) {
	if (!cursor)
		return {};
	return cursor.get_all("chord", name) ?? {};
}

function collect_cgroups(proxy, run_dir) {
	let out = [];
	let missing = [];
	let names = opt_list(proxy, "bypass_cgroup");
	for (let i = 0; i < length(names); i++) {
		let p = as_trim(names[i]);
		while (substr(p, 0, 1) == "/")
			p = substr(p, 1);
		if (p == "" || index(p, "..") >= 0)
			continue;
		let raw_parts = split(p, "/");
		let parts = [];
		let bad = false;
		for (let j = 0; j < length(raw_parts); j++) {
			let seg = raw_parts[j];
			if (seg == "")
				continue;
			if (!valid_token(seg)) {
				bad = true;
				break;
			}
			parts[length(parts)] = seg;
		}
		if (bad || length(parts) == 0)
			continue;
		let norm = "";
		for (let j = 0; j < length(parts); j++) {
			if (j > 0)
				norm += "/";
			norm += parts[j];
		}
		let cg_fs = "/sys/fs/cgroup/" + norm;
		if (norm == "services/chord" && !access(cg_fs) && access("/sys/fs/cgroup/services"))
			mkdir(cg_fs, 448);
		if (!access(cg_fs)) {
			add_unique(missing, norm);
			continue;
		}
		add_unique(out, { level: length(parts), path: norm });
	}
	if (run_dir != null && run_dir != "") {
		let missing_file = run_dir + "/missing-cgroups";
		if (length(missing) > 0) {
			mkdir(run_dir, 493);
			let content = "";
			for (let i = 0; i < length(missing); i++)
				content += missing[i] + "\n";
			let tmp = missing_file + ".tmp";
			if (writefile(tmp, content) != null) {
				if (!rename(tmp, missing_file)) {
					writefile(missing_file, content);
					unlink(tmp);
				}
			} else {
				writefile(missing_file, content);
			}
		} else if (access(missing_file)) {
			unlink(missing_file);
		}
	}
	return out;
}

function classify_acl_value(res, value) {
	let v = as_trim(value);
	if (v == "")
		return;
	if (index(v, ":") >= 0 || index(v, "-") >= 0) {
		let m = normalize_mac(v);
		if (m != null) {
			add_unique(res.mac, m);
			return;
		}
	}
	if (valid_ipv4(v)) {
		add_unique(res.ip, v);
		return;
	}
	if (valid_ipv6(v)) {
		add_unique(res.ip6, v);
		return;
	}
}

function collect_acl(cursor, proxy) {
	let res = { mode: "all", mac: [], ip: [], ip6: [] };
	let mode = as_trim(opt(proxy, "access_control_mode", "all"));
	if (mode == "whitelist" || mode == "allowlist" || mode == "allow")
		res.mode = "whitelist";
	else if (mode == "blacklist" || mode == "denylist" || mode == "deny" || mode == "block")
		res.mode = "blacklist";

	if (res.mode == "whitelist") {
		let keys = [
			"access_control_mac", "access_control_ip", "access_control_ip6",
			"whitelist_mac", "whitelist_ip", "whitelist_ip6",
			"acl_mac", "acl_ip", "acl_ip6",
			"allow_mac", "allow_ip", "allow_ip6",
			"access_control"
		];
		for (let i = 0; i < length(keys); i++) {
			let values = opt_list(proxy, keys[i]);
			for (let j = 0; j < length(values); j++)
				classify_acl_value(res, values[j]);
		}
	} else if (res.mode == "blacklist") {
		let keys = [
			"access_control_mac", "access_control_ip", "access_control_ip6",
			"blacklist_mac", "blacklist_ip", "blacklist_ip6",
			"acl_mac", "acl_ip", "acl_ip6",
			"deny_mac", "deny_ip", "deny_ip6",
			"bypass_mac", "bypass_ip",
			"access_control"
		];
		for (let i = 0; i < length(keys); i++) {
			let values = opt_list(proxy, keys[i]);
			for (let j = 0; j < length(values); j++)
				classify_acl_value(res, values[j]);
		}
	}

	if (res.mode == "all")
		return res;

	let types = ["device", "acl", "access_control"];
	for (let ti = 0; ti < length(types); ti++) {
		if (!cursor)
			break;
		cursor.foreach("chord", types[ti], function(s) {
			if (s == null)
				return;
			if (as_bool(s.enabled, true) == false)
				return;
			let action = as_trim(s.mode ?? s.action ?? "");
			let use = false;
			if (res.mode == "whitelist")
				use = (action == "" || action == "allow" || action == "proxy" || action == "whitelist");
			else
				use = (action == "deny" || action == "block" || action == "bypass" || action == "blacklist");
			if (!use)
				return;
			if (s.mac != null) {
				let vals = as_array(s.mac);
				for (let k = 0; k < length(vals); k++)
					classify_acl_value(res, vals[k]);
			}
			if (s.ip != null) {
				let vals = as_array(s.ip);
				for (let k = 0; k < length(vals); k++)
					classify_acl_value(res, vals[k]);
			}
		});
	}
	return res;
}

function resolve_network_devices(nc, net_name, out) {
	let name = as_trim(net_name);
	if (name == "" || !valid_token(name))
		return;
	// If it already exists as a Linux netdev (e.g. br-lan, wg0), include directly.
	if (access("/sys/class/net/" + name)) {
		add_unique(out, name);
	}
	if (!nc)
		return;
	let sec = nc.get_all("network", name);
	if (!sec)
		return;
	let proto = as_trim(sec.proto);
	if (proto == "wireguard") {
		add_unique(out, name);
		return;
	}
	let keys = ["device", "ifname"];
	for (let k = 0; k < length(keys); k++) {
		let vals = as_array(sec[keys[k]]);
		for (let i = 0; i < length(vals); i++) {
			let dev = as_trim(vals[i]);
			if (dev != "" && valid_token(dev))
				add_unique(out, dev);
		}
	}
}

function collect_lan_ifaces(proxy) {
	let out = [];
	let nc = uci.cursor();
	if (nc)
		nc.load("network");

	// Honor explicit proxy.lan_inbound_interface if configured; otherwise default
	// strictly to the 'lan' network (br-lan) to avoid hijacking unrelated interfaces.
	let explicit = opt_list(proxy, "lan_inbound_interface");
	if (length(explicit) > 0) {
		for (let i = 0; i < length(explicit); i++)
			resolve_network_devices(nc, explicit[i], out);
	} else {
		resolve_network_devices(nc, "lan", out);
	}

	if (length(out) == 0)
		out[0] = "br-lan";
	return out;
}

function iface_is_ethernet(name) {
	let type_path = "/sys/class/net/" + name + "/type";
	if (access(type_path)) {
		let data = readfile(type_path);
		if (data != null)
			return trim(data) == "1";
	}
	// No sysfs entry: conservatively treat known L3 tunnel/PPP names as
	// lacking Ethernet headers and everything else as Ethernet-like.
	let l3_prefixes = ["wg", "pppoe-", "tun", "tailscale"];
	for (let i = 0; i < length(l3_prefixes); i++) {
		let p = l3_prefixes[i];
		if (length(name) >= length(p) && substr(name, 0, length(p)) == p)
			return false;
	}
	return true;
}

function read_ip_list(path, ipv6, dest) {
	let data = readfile(path);
	if (data == null)
		return;
	let seen = {};
	for (let i = 0; i < length(dest); i++)
		seen[dest[i]] = true;
	let lines = split(data, "\n");
	for (let i = 0; i < length(lines); i++) {
		let line = trim(lines[i]);
		if (line == "" || substr(line, 0, 1) == "#")
			continue;
		let hash = index(line, "#");
		if (hash >= 0)
			line = trim(substr(line, 0, hash));
		if (line == "" || seen[line])
			continue;
		if (ipv6 ? valid_ipv6(line) : valid_ipv4(line)) {
			seen[line] = true;
			dest[length(dest)] = line;
		}
		if (length(dest) >= 100000)
			break;
	}
}

function load_settings() {
	let cursor = uci.cursor();
	if (cursor)
		cursor.load("chord");

	let global = get_section(cursor, "global");
	let proxy = get_section(cursor, "proxy");
	let dns = get_section(cursor, "dns");
	let adblock = get_section(cursor, "adblock");

	let run_dir = get_run_dir(cursor);
	let geodata_dir = "/etc/chord/geodata";

	let legacy_mode = lower_ascii(as_trim(opt(proxy, "mode", "redirect")));
	let legacy_tproxy = (legacy_mode == "tproxy");

	let tcp_raw = lower_ascii(as_trim(opt(proxy, "tcp_mode", "")));
	let tcp_mode;
	if (tcp_raw == "")
		tcp_mode = legacy_tproxy ? "tproxy" : "redirect";
	else if (tcp_raw == "tproxy" || tcp_raw == "redirect" || tcp_raw == "disabled")
		tcp_mode = tcp_raw;
	else
		tcp_mode = legacy_tproxy ? "tproxy" : "redirect";

	let udp_raw = lower_ascii(as_trim(opt(proxy, "udp_mode", "")));
	let udp_mode;
	if (udp_raw == "")
		udp_mode = legacy_tproxy ? "tproxy" : "disabled";
	else if (udp_raw == "tproxy")
		udp_mode = "tproxy";
	else if (udp_raw == "disabled")
		udp_mode = "disabled";
	else
		udp_mode = legacy_tproxy ? "tproxy" : "disabled";

	let tproxy_active = (tcp_mode == "tproxy" || udp_mode == "tproxy");

	let dns_access = as_trim(opt(dns, "access_mode", "dnat"));
	let dns_off = (dns_access == "disabled" || dns_access == "none" || dns_access == "off");
	let exclusive_53 = (dns_access == "exclusive_53" || dns_access == "exclusive");

	let china_v4 = [];
	let china_v6 = [];
	read_ip_list(geodata_dir + "/china_ip.txt", false, china_v4);
	read_ip_list(geodata_dir + "/china_ip6.txt", true, china_v6);

	let lan_ifaces = collect_lan_ifaces(proxy);
	let lan_l2_ifaces = [];
	for (let i = 0; i < length(lan_ifaces); i++) {
		if (iface_is_ethernet(lan_ifaces[i]))
			lan_l2_ifaces[length(lan_l2_ifaces)] = lan_ifaces[i];
	}

	return {
		run_dir: run_dir,
		geodata_dir: geodata_dir,
		mode: legacy_mode,
		tcp_mode: tcp_mode,
		udp_mode: udp_mode,
		tproxy_active: tproxy_active,
		redir_port: parse_uint(opt(proxy, "redir_port", "7891"), 7891, 1, 65535),
		tproxy_port: parse_uint(opt(proxy, "tproxy_port", "7892"), 7892, 1, 65535),
		ipv4: as_bool(opt(proxy, "ipv4_proxy", "1"), true),
		ipv6: as_bool(opt(proxy, "ipv6_proxy", "1"), true),
		china_bypass: as_bool(opt(proxy, "china_ip_bypass", "1"), true),
		router_proxy: as_bool(opt(proxy, "router_proxy", "1"), true),
		routing_mark: valid_mark(opt(global, "routing_mark", "9011"), "9011"),
		tproxy_mark: valid_mark(opt(proxy, "tproxy_mark", "0x2334"), "0x2334"),
		tproxy_table: "" + parse_uint(opt(proxy, "tproxy_table", "233"), 233, 1, 252),
		cgroups: collect_cgroups(proxy, run_dir),
		bypass_users: collect_ids(proxy, "bypass_user"),
		bypass_groups: collect_ids(proxy, "bypass_group"),
		acl: collect_acl(cursor, proxy),
		lan_ifaces: lan_ifaces,
		lan_l2_ifaces: lan_l2_ifaces,
		china_v4: china_v4,
		china_v6: china_v6,
		dns_access: dns_access,
		dns_off: dns_off,
		exclusive_53: exclusive_53,
		dns_ipv6: as_bool(opt(dns, "ipv6_dns", "1"), true),
		tap_port: parse_uint(opt(dns, "tap_port", "1053"), 1053, 1, 65535),
		core_dns_port: parse_uint(opt(dns, "core_dns_port", "1054"), 1054, 1, 65535),
		ring_capacity: parse_uint(opt(adblock, "ring_capacity", "2000"), 2000, 1, 1000000),
		global: global
	};
}

function nft_elements(vals, quote) {
	let out = "";
	for (let i = 0; i < length(vals); i++) {
		if (i > 0)
			out += ", ";
		if (quote)
			out += "\"" + vals[i] + "\"";
		else
			out += vals[i];
	}
	return out;
}

function emit_acl(lines, indent, acl, s) {
	let l2_count = (s != null && s.lan_l2_ifaces != null) ? length(s.lan_l2_ifaces) : 0;
	let has_l2 = (l2_count > 0);
	let has_l3 = true;
	if (s != null && s.lan_ifaces != null)
		has_l3 = (length(s.lan_ifaces) > l2_count);

	if (acl.mode == "whitelist") {
		if (has_l2) {
			lines[length(lines)] = indent + "iifname @lan_l2_ifaces meta nfproto ipv4 ether saddr != @acl_mac ip saddr != @acl_ip return";
			lines[length(lines)] = indent + "iifname @lan_l2_ifaces meta nfproto ipv6 ether saddr != @acl_mac ip6 saddr != @acl_ip6 return";
		}
		if (!has_l2 || has_l3) {
			let l3_guard = has_l2 ? "iifname != @lan_l2_ifaces " : "";
			lines[length(lines)] = indent + l3_guard + "meta nfproto ipv4 ip saddr != @acl_ip return";
			lines[length(lines)] = indent + l3_guard + "meta nfproto ipv6 ip6 saddr != @acl_ip6 return";
		}
	} else if (acl.mode == "blacklist") {
		if (has_l2)
			lines[length(lines)] = indent + "iifname @lan_l2_ifaces ether saddr @acl_mac return";
		lines[length(lines)] = indent + "meta nfproto ipv4 ip saddr @acl_ip return";
		lines[length(lines)] = indent + "meta nfproto ipv6 ip6 saddr @acl_ip6 return";
	}
}

function emit_common_bypass(lines, indent, is_output, s, include_acl) {
	if (is_output) {
		lines[length(lines)] = indent + "oifname \"lo\" return";
		if (s.routing_mark != "" && s.routing_mark != "0")
			lines[length(lines)] = indent + "meta mark " + s.routing_mark + " return";
		for (let i = 0; i < length(s.cgroups); i++) {
			let cg = s.cgroups[i];
			lines[length(lines)] = indent + "socket cgroupv2 level " + cg.level + " \"" + cg.path + "\" return";
		}
		for (let i = 0; i < length(s.bypass_users); i++)
			lines[length(lines)] = indent + "meta skuid " + s.bypass_users[i] + " return";
		for (let i = 0; i < length(s.bypass_groups); i++)
			lines[length(lines)] = indent + "meta skgid " + s.bypass_groups[i] + " return";
	} else {
		lines[length(lines)] = indent + "iifname \"lo\" return";
	}

	// Local/private/multicast destinations are never proxied. 198.18.0.0/15
	// (the Fake-IP range) is deliberately NOT bypassed.
	lines[length(lines)] = indent + "meta nfproto ipv4 ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4 } return";
	lines[length(lines)] = indent + "meta nfproto ipv6 ip6 daddr { ::/128, ::1/128, ::ffff:0:0/96, 64:ff9b::/96, 100::/64, 2001:db8::/32, fc00::/7, fe80::/10, ff00::/8 } return";
	lines[length(lines)] = indent + "fib daddr type local return";

	if (s.china_bypass) {
		if (s.ipv4)
			lines[length(lines)] = indent + "meta nfproto ipv4 ip daddr @china_ip return";
		if (s.ipv6)
			lines[length(lines)] = indent + "meta nfproto ipv6 ip6 daddr @china_ip6 return";
	}

	if (include_acl)
		emit_acl(lines, indent, s.acl, s);
}

function emit_sets(lines, s) {
	lines[length(lines)] = "  set china_ip {";
	lines[length(lines)] = "    type ipv4_addr";
	lines[length(lines)] = "    flags interval";
	lines[length(lines)] = "    auto-merge";
	if (length(s.china_v4) > 0)
		lines[length(lines)] = "    elements = { " + nft_elements(s.china_v4, false) + " }";
	lines[length(lines)] = "  }";

	lines[length(lines)] = "  set china_ip6 {";
	lines[length(lines)] = "    type ipv6_addr";
	lines[length(lines)] = "    flags interval";
	lines[length(lines)] = "    auto-merge";
	if (length(s.china_v6) > 0)
		lines[length(lines)] = "    elements = { " + nft_elements(s.china_v6, false) + " }";
	lines[length(lines)] = "  }";

	lines[length(lines)] = "  set acl_mac {";
	lines[length(lines)] = "    type ether_addr";
	if (length(s.acl.mac) > 0)
		lines[length(lines)] = "    elements = { " + nft_elements(s.acl.mac, false) + " }";
	lines[length(lines)] = "  }";

	lines[length(lines)] = "  set acl_ip {";
	lines[length(lines)] = "    type ipv4_addr";
	lines[length(lines)] = "    flags interval";
	lines[length(lines)] = "    auto-merge";
	if (length(s.acl.ip) > 0)
		lines[length(lines)] = "    elements = { " + nft_elements(s.acl.ip, false) + " }";
	lines[length(lines)] = "  }";

	lines[length(lines)] = "  set acl_ip6 {";
	lines[length(lines)] = "    type ipv6_addr";
	lines[length(lines)] = "    flags interval";
	lines[length(lines)] = "    auto-merge";
	if (length(s.acl.ip6) > 0)
		lines[length(lines)] = "    elements = { " + nft_elements(s.acl.ip6, false) + " }";
	lines[length(lines)] = "  }";

	lines[length(lines)] = "  set lan_ifaces {";
	lines[length(lines)] = "    type ifname";
	lines[length(lines)] = "    elements = { " + nft_elements(s.lan_ifaces, true) + " }";
	lines[length(lines)] = "  }";

	if (length(s.lan_l2_ifaces) > 0) {
		lines[length(lines)] = "  set lan_l2_ifaces {";
		lines[length(lines)] = "    type ifname";
		lines[length(lines)] = "    elements = { " + nft_elements(s.lan_l2_ifaces, true) + " }";
		lines[length(lines)] = "  }";
	}
}

function emit_dns_nat_rules(lines, indent, s) {
	if (s.dns_off)
		return;
	lines[length(lines)] = indent + "# redirect LAN :53 -> :" + s.tap_port + " (preserves real client source IP, IPv4+IPv6)";
	lines[length(lines)] = indent + "iifname @lan_ifaces meta nfproto ipv4 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.tap_port;
	if (s.dns_ipv6)
		lines[length(lines)] = indent + "iifname @lan_ifaces meta nfproto ipv6 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.tap_port;
}

function emit_dns_output_rules(lines, indent, s) {
	if (s.dns_off)
		return;
	lines[length(lines)] = indent + "# router-local :53 -> loopback goes to tap :" + s.tap_port + ", non-loopback goes to 127.0.0.1-bound core :" + s.core_dns_port + " (keeps UDP conntrack src=127.0.0.1)";
	// Non-loopback local :53 hijacking is enabled in exclusive_53 mode OR when
	// router_proxy is enabled (so local router processes using WAN ISP resolv.conf
	// still resolve via Chord while bypass_cgroup exempts chord/dnsmasq).
	let hijack_non_loopback = s.exclusive_53 || s.router_proxy;
	lines[length(lines)] = indent + "meta nfproto ipv4 ip daddr 127.0.0.1 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.tap_port;
	if (hijack_non_loopback)
		lines[length(lines)] = indent + "meta nfproto ipv4 ip daddr != 127.0.0.1 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.core_dns_port;
	if (s.dns_ipv6) {
		lines[length(lines)] = indent + "meta nfproto ipv6 ip6 daddr ::1 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.tap_port;
		if (hijack_non_loopback)
			lines[length(lines)] = indent + "meta nfproto ipv6 ip6 daddr != ::1 meta l4proto { tcp, udp } th dport 53 redirect to :" + s.core_dns_port;
	}
}

function emit_cgroup_rules(lines, indent, s) {
	if (s.routing_mark != "" && s.routing_mark != "0")
		lines[length(lines)] = indent + "meta mark " + s.routing_mark + " return";
	for (let i = 0; i < length(s.cgroups); i++) {
		let cg = s.cgroups[i];
		lines[length(lines)] = indent + "socket cgroupv2 level " + cg.level + " \"" + cg.path + "\" return";
	}
	for (let i = 0; i < length(s.bypass_users); i++)
		lines[length(lines)] = indent + "meta skuid " + s.bypass_users[i] + " return";
	for (let i = 0; i < length(s.bypass_groups); i++)
		lines[length(lines)] = indent + "meta skgid " + s.bypass_groups[i] + " return";
}

function tproxy_l4protos(s) {
	let tcp = (s.tcp_mode == "tproxy");
	let udp = (s.udp_mode == "tproxy");
	if (tcp && udp)
		return "{ tcp, udp }";
	if (udp)
		return "udp";
	return "tcp";
}

function emit_tproxy_chains(lines, s, use_own_dns_chains) {
	if (use_own_dns_chains && !s.dns_off) {
		lines[length(lines)] = "  chain dns_nat {";
		lines[length(lines)] = "    type nat hook prerouting priority dstnat + 1; policy accept;";
		lines[length(lines)] = "    iifname \"lo\" return";
		lines[length(lines)] = "    iifname != @lan_ifaces return";
		emit_acl(lines, "    ", s.acl, s);
		emit_dns_nat_rules(lines, "    ", s);
		lines[length(lines)] = "  }";
	}

	let prerouting_name = use_own_dns_chains ? "prerouting" : "tproxy_prerouting";
	let l4 = tproxy_l4protos(s);
	lines[length(lines)] = "  chain " + prerouting_name + " {";
	lines[length(lines)] = "    # tproxy mode (" + l4 + ")";
	lines[length(lines)] = "    type filter hook prerouting priority mangle; policy accept;";
	lines[length(lines)] = "    iifname \"lo\" return";
	lines[length(lines)] = "    iifname != @lan_ifaces return";
	emit_acl(lines, "    ", s.acl, s);
	emit_common_bypass(lines, "    ", false, s, false);
	lines[length(lines)] = "    meta l4proto { tcp, udp } th dport 53 return";
	if (s.ipv4)
		lines[length(lines)] = "    meta nfproto ipv4 meta l4proto " + l4 + " meta mark set " + s.tproxy_mark + " tproxy ip to :" + s.tproxy_port + " accept";
	if (s.ipv6)
		lines[length(lines)] = "    meta nfproto ipv6 meta l4proto " + l4 + " meta mark set " + s.tproxy_mark + " tproxy ip6 to :" + s.tproxy_port + " accept";
	lines[length(lines)] = "  }";

	if (s.router_proxy) {
		lines[length(lines)] = "  chain output_mark {";
		lines[length(lines)] = "    type route hook output priority mangle; policy accept;";
		emit_common_bypass(lines, "    ", true, s, false);
		lines[length(lines)] = "    meta l4proto { tcp, udp } th dport 53 return";
		lines[length(lines)] = "    meta l4proto " + l4 + " meta mark set " + s.tproxy_mark + " accept";
		lines[length(lines)] = "  }";
	}

	if (use_own_dns_chains && !s.dns_off) {
		lines[length(lines)] = "  chain dns_output {";
		lines[length(lines)] = "    type nat hook output priority filter; policy accept;";
		emit_cgroup_rules(lines, "    ", s);
		emit_dns_output_rules(lines, "    ", s);
		lines[length(lines)] = "  }";
	}
}

function emit_redirect_chains(lines, s, tcp_redirect) {
	lines[length(lines)] = "  chain prerouting {";
	lines[length(lines)] = tcp_redirect
		? "    # redirect mode combined DNS/proxy NAT chain"
		: "    # DNS-only NAT chain (TCP/UDP proxy disabled)";
	lines[length(lines)] = "    type nat hook prerouting priority dstnat + 1; policy accept;";
	lines[length(lines)] = "    iifname \"lo\" return";
	emit_acl(lines, "    ", s.acl, s);
	emit_dns_nat_rules(lines, "    ", s);
	lines[length(lines)] = "    iifname != @lan_ifaces return";
	emit_common_bypass(lines, "    ", false, s, false);
	lines[length(lines)] = "    meta l4proto { tcp, udp } th dport 53 return";
	if (tcp_redirect) {
		if (s.ipv4)
			lines[length(lines)] = "    meta nfproto ipv4 meta l4proto tcp redirect to :" + s.redir_port;
		if (s.ipv6)
			lines[length(lines)] = "    meta nfproto ipv6 meta l4proto tcp redirect to :" + s.redir_port;
	}
	lines[length(lines)] = "  }";

	if (s.router_proxy || !s.dns_off) {
		lines[length(lines)] = "  chain output {";
		lines[length(lines)] = "    type nat hook output priority filter; policy accept;";
		emit_cgroup_rules(lines, "    ", s);
		if (!s.dns_off)
			emit_dns_output_rules(lines, "    ", s);
		if (s.router_proxy) {
			emit_common_bypass(lines, "    ", true, s, false);
			lines[length(lines)] = "    meta l4proto { tcp, udp } th dport 53 return";
			if (tcp_redirect) {
				if (s.ipv4)
					lines[length(lines)] = "    meta nfproto ipv4 meta l4proto tcp redirect to :" + s.redir_port;
				if (s.ipv6)
					lines[length(lines)] = "    meta nfproto ipv6 meta l4proto tcp redirect to :" + s.redir_port;
			}
		} else {
			lines[length(lines)] = "    oifname \"lo\" return";
		}
		lines[length(lines)] = "  }";
	}
}

function emit_proxy_chains(lines, s) {
	let tcp_redirect = (s.tcp_mode == "redirect");
	let has_tproxy = s.tproxy_active;
	if (tcp_redirect || !has_tproxy)
		emit_redirect_chains(lines, s, tcp_redirect);
	if (has_tproxy)
		emit_tproxy_chains(lines, s, !tcp_redirect);
}

function build_ruleset(s) {
	let lines = [];
	lines[length(lines)] = "# Managed by chord firewall.uc; do not edit.";
	lines[length(lines)] = "table inet " + NFT_TABLE;
	lines[length(lines)] = "delete table inet " + NFT_TABLE;
	lines[length(lines)] = "table inet " + NFT_TABLE + " {";
	emit_sets(lines, s);
	emit_proxy_chains(lines, s);
	lines[length(lines)] = "}";
	let base_ruleset = join("\n", lines) + "\n";
	let dropins = collect_nft_dropins(NFT_DROPIN_DIR, s.run_dir, base_ruleset);
	let out = base_ruleset;
	for (let i = 0; i < length(dropins); i++)
		out += "include \"" + escape_include_path(dropins[i]) + "\"\n";
	return out;
}

function apply_nft(ruleset, run_dir) {
	mkdir(run_dir, 493);
	let tmp = run_dir + "/firewall.nft.tmp";
	if (writefile(tmp, ruleset) == null) {
		log_warn("failed to write " + tmp);
		return false;
	}
	let res = run_cmd("nft -f " + shquote(tmp));
	if (res.code != 0) {
		log_warn("nft apply failed: " + trim(res.output));
		unlink(tmp);
		return false;
	}
	if (access(run_dir + "/firewall.nft")) {
		rename(run_dir + "/firewall.nft", run_dir + "/firewall.nft.old");
		unlink(run_dir + "/firewall.nft.old");
	}
	rename(tmp, run_dir + "/firewall.nft");
	return true;
}

function tproxy_state_path(run_dir) {
	return run_dir + "/tproxy.state";
}

function cleanup_tproxy(run_dir) {
	let state_path = tproxy_state_path(run_dir);
	let st = parse_kv_file(state_path);
	if (length(keys(st)) == 0) {
		if (access(state_path))
			unlink(state_path);
		return;
	}
	let mark = valid_mark(st.mark ?? "0x2334", "0x2334");
	let table = "" + parse_uint(st.table ?? "233", 233, 1, 252);
	if (st.v4 != "0") {
		run_cmd("ip rule del fwmark " + mark + " lookup " + table);
		run_cmd("ip route flush table " + table);
	}
	if (st.v6 != "0") {
		run_cmd("ip -6 rule del fwmark " + mark + " lookup " + table);
		run_cmd("ip -6 route flush table " + table);
	}
	unlink(state_path);
}

function apply_tproxy_policy(s) {
	cleanup_tproxy(s.run_dir);
	if (s.ipv4) {
		run_cmd("ip rule del fwmark " + s.tproxy_mark + " lookup " + s.tproxy_table);
		let r = run_cmd("ip rule add fwmark " + s.tproxy_mark + " lookup " + s.tproxy_table);
		if (r.code != 0)
			log_warn("ip rule add failed: " + trim(r.output));
		r = run_cmd("ip route replace local 0.0.0.0/0 dev lo table " + s.tproxy_table);
		if (r.code != 0)
			log_warn("ip route replace failed: " + trim(r.output));
	}
	if (s.ipv6) {
		run_cmd("ip -6 rule del fwmark " + s.tproxy_mark + " lookup " + s.tproxy_table);
		let r = run_cmd("ip -6 rule add fwmark " + s.tproxy_mark + " lookup " + s.tproxy_table);
		if (r.code != 0)
			log_warn("ip -6 rule add failed: " + trim(r.output));
		r = run_cmd("ip -6 route replace local ::/0 dev lo table " + s.tproxy_table);
		if (r.code != 0)
			log_warn("ip -6 route replace failed: " + trim(r.output));
	}
	let state = "mark=" + s.tproxy_mark + "\n" +
		"table=" + s.tproxy_table + "\n" +
		"v4=" + (s.ipv4 ? "1" : "0") + "\n" +
		"v6=" + (s.ipv6 ? "1" : "0") + "\n";
	writefile(tproxy_state_path(s.run_dir), state);
}

function cleanup_firewall(s) {
	cleanup_tproxy(s.run_dir);
	let res = run_cmd("nft delete table inet " + NFT_TABLE);
	// Missing table is not an error.
	if (res.code != 0 && index(res.output, "No such file") < 0)
		log_warn("nft delete failed: " + trim(res.output));
}

function apply_firewall(s) {
	let ruleset = build_ruleset(s);
	if (!apply_nft(ruleset, s.run_dir))
		return false;
	if (s.tproxy_active)
		apply_tproxy_policy(s);
	else
		cleanup_tproxy(s.run_dir);
	return true;
}

function parse_action() {
	let action = "apply";
	if (type(ARGV) == "array") {
		for (let i = 0; i < length(ARGV); i++) {
			let a = "" + ARGV[i];
			if (a == "apply" || a == "setup" || a == "reload")
				action = "apply";
			else if (a == "cleanup" || a == "stop" || a == "delete")
				action = "cleanup";
			else if (a == "status")
				action = "status";
		}
	}
	return action;
}

let action = parse_action();
let settings = load_settings();

if (action == "cleanup") {
	cleanup_firewall(settings);
	exit(0);
}

if (action == "status") {
	let res = run_cmd("nft list table inet " + NFT_TABLE);
	if (res.code == 0)
		print(res.output);
	else
		print("table inet " + NFT_TABLE + " not present\n");
	exit(0);
}

if (!apply_firewall(settings))
	exit(1);

exit(0);
